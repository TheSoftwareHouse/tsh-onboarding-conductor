import { useEffect, useRef, useState, type ReactElement, type ReactNode } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { HttpStatusCode } from 'axios';
import { readDraftError } from '@/api/workflows/workflow-drafts';
import { workflowQueries } from '@/api/workflows/workflow-queries';
import { WORKFLOW_VERSION_STATUS } from '@/api/workflows/workflow-versions';
import { LoadFailure } from '@/components/ui/LoadFailure/LoadFailure';
import { Button } from '@/components/ui/Button/Button';
import { ErrorState } from '@/components/ui/ErrorState/ErrorState';
import { Loader } from '@/components/ui/Loader/Loader';
import { PermissionGate } from '@/components/ui/PermissionGate/PermissionGate';
import { formatDateTime } from '@/lib/format-date-time';
import { useAccess } from '@/lib/use-access';
import { useEditHistory } from '../../hooks/useEditHistory';
import { useDeleteDraft } from '../../hooks/useDeleteDraft';
import { usePublishDraft } from '../../hooks/usePublishDraft';
import { useSaveDraft } from '../../hooks/useSaveDraft';
import { useValidateDraft } from '../../hooks/useValidateDraft';
import { useWorkflowDetailsSearchParams } from '../../hooks/useWorkflowDetailsSearchParams';
import { JSON_INDENT } from '../../constants/json-indent';
import { describePublishConnectorNotes } from '../../utils/describe-publish-connector-notes';
import { findFailedStep } from '../../utils/find-failed-step';
import { parseWorkflowDocument } from '../../utils/parse-workflow-document';
import type { CanvasFailure } from '../AuthoredCanvas/CanvasStatus';
import { DeleteDraftAction } from './DeleteDraftAction';
import { DraftCanvas } from './DraftCanvas';
import { DraftGraph } from './DraftGraph';
import { JsonEditor } from '../JsonEditor';
import { VersionTabs } from '../VersionTabs/VersionTabs';
import { PublishDraftDialog } from './PublishDraftDialog';
import { UnsavedChangesGuard } from './UnsavedChangesGuard';
import { ValidationResult, type ValidationOutcome } from './ValidationResult';

export interface DraftHeaderSlots {
  /** The draft's label, once it is read. */
  name?: string | null;
  actions?: ReactNode;
  note?: ReactNode;
}

export interface DraftEditorProps {
  workflowId: string;
  version: number;
  /** The page's header, handed the editor's actions and note: they live with the editor's state. */
  renderHeader: (slots: DraftHeaderSlots) => ReactElement;
}

/** `/workflows/:workflowId?version=N` for a draft: the stored document as JSON or as a graph, with its write actions. */
export function DraftEditor({ workflowId, version, renderHeader }: DraftEditorProps): ReactElement {
  const {
    data: draft,
    error,
    isError,
    refetch,
  } = useQuery(workflowQueries.document(workflowId, version));
  const canWrite = useAccess().can('workflow:write');
  const [isPublishModalOpen, setIsPublishModalOpen] = useState(false);
  const { data: pinnedDefinition } = useQuery({
    ...workflowQueries.detail(workflowId, version),
    enabled: isPublishModalOpen,
  });
  const validateMutation = useValidateDraft();
  // Set by a successful save, delete or publish, and cleared by the next edit.
  const isWritten = useRef(false);
  const markWritten = (): void => {
    isWritten.current = true;
  };
  const saveMutation = useSaveDraft(workflowId, version, markWritten);
  const deleteMutation = useDeleteDraft(workflowId, version, markWritten);
  const publishMutation = usePublishDraft(workflowId, version, markWritten);
  const { view, step, setView, setStep } = useWorkflowDetailsSearchParams();
  // `null` means the editor shows the saved document untouched.
  const [edited, setEdited] = useState<string | null>(null);
  const [outcome, setOutcome] = useState<ValidationOutcome | null>(null);
  // The last compile failure, pinned to its step by name so editing toward a fix keeps it in view.
  const [failure, setFailure] = useState<CanvasFailure | null>(null);
  const editHistory = useEditHistory();
  // Bumped on every edit, so a compile that was sent for older text is dropped when it lands.
  const textRevision = useRef(0);
  // The revision a compile is in flight for, so a repeated request for the same text is dropped.
  const compilingRevision = useRef<number | null>(null);
  const queryClient = useQueryClient();
  // Published or retired since the versions list was read: refetching it moves the page to the read-only view.
  const isNoLongerDraft = draft !== undefined && draft.status !== WORKFLOW_VERSION_STATUS.draft;

  useEffect(() => {
    if (isNoLongerDraft) {
      void queryClient.invalidateQueries({
        queryKey: workflowQueries.versions(workflowId).queryKey,
      });
    }
  }, [isNoLongerDraft, queryClient, workflowId]);

  if (isNoLongerDraft) {
    return (
      <>
        {renderHeader({})}
        <Loader label="This version is no longer a draft. Opening it…" />
      </>
    );
  }

  if (draft === undefined) {
    return (
      <>
        {renderHeader({})}
        {!isError ? (
          <Loader label="Loading draft…" />
        ) : error.status === HttpStatusCode.NotFound ? (
          <ErrorState
            kind="notFound"
            title="This draft no longer exists"
            body="It was deleted or published from another tab. Choose a version from the list."
          />
        ) : (
          <LoadFailure subject="this draft" error={error} onRetry={() => void refetch()} />
        )}
      </>
    );
  }

  const { document: storedDocument } = draft;
  const saved = JSON.stringify(storedDocument, null, JSON_INDENT);
  const text = edited ?? saved;
  const dirty = edited !== null && edited !== saved;
  const busy =
    validateMutation.isPending ||
    saveMutation.isPending ||
    deleteMutation.isPending ||
    publishMutation.isPending;

  function showText(next: string): void {
    isWritten.current = false;
    textRevision.current += 1;
    setEdited(next);
    setOutcome(null);
  }

  function handleChange(next: string): void {
    // The JSON editor echoes text it was handed (an undo, a canvas edit) back as a change; that is not an edit.
    if (next === text) return;
    editHistory.record(text);
    showText(next);
  }

  function handleUndo(): void {
    const previous = editHistory.undo(text);
    if (previous !== null) showText(previous);
  }

  function handleRedo(): void {
    const next = editHistory.redo(text);
    if (next !== null) showText(next);
  }

  function handleDiscard(): void {
    textRevision.current += 1;
    setEdited(null);
    setOutcome(null);
    setFailure(null);
    editHistory.clear();
  }

  // Validate, Publish and the Compiled graph tab share this: the result is kept only if the text has not changed since.
  function compileText(onValid?: () => void): void {
    const parsed = parseWorkflowDocument(text);
    if (!parsed.ok) {
      setOutcome({ kind: 'syntax', message: parsed.message });
      return;
    }
    const sentRevision = textRevision.current;
    const sentText = text;
    const isCurrent = (): boolean => textRevision.current === sentRevision;
    compilingRevision.current = sentRevision;
    validateMutation.mutate(parsed.document, {
      onSettled: () => {
        if (compilingRevision.current === sentRevision) {
          compilingRevision.current = null;
        }
      },
      onSuccess: ({ stepCount, workflow }) => {
        if (isCurrent()) {
          setOutcome({ kind: 'valid', stepCount, workflow });
          setFailure(null);
          onValid?.();
        }
      },
      onError: (error) => {
        if (isCurrent()) {
          setOutcome({ kind: 'invalid', error });
          const read = readDraftError(error);
          setFailure(
            read === null
              ? null
              : {
                  reason: read.reason ?? error.message,
                  path: read.path ?? null,
                  step: findFailedStep(sentText, read.path),
                },
          );
        }
      },
    });
  }

  // The Compiled graph tab's request: a compile already in flight for this text is not sent twice (Strict Mode runs effects twice).
  function compileForGraph(): void {
    if (compilingRevision.current !== textRevision.current) {
      compileText();
    }
  }

  function handleSave(): void {
    const parsed = parseWorkflowDocument(text);
    if (!parsed.ok) {
      setOutcome({ kind: 'syntax', message: parsed.message });
      return;
    }
    // Edits typed while the save was in flight stay; only the text that was sent is settled.
    const sent = text;
    saveMutation.mutate(parsed.document, {
      onSuccess: (draft) => {
        // A moved draft remounts the editor under its new key, so there is nothing to settle here.
        if (draft.workflowId === workflowId && draft.version === version) {
          setEdited((current) => (current === sent ? null : current));
        }
      },
    });
  }

  // A save never compiles, so a saved draft can still be invalid; Publish is disabled while dirty, so `text` is the stored document.
  function handlePublish(): void {
    compileText(() => setIsPublishModalOpen(true));
  }

  function handleConfirmPublish(): void {
    publishMutation.mutate(undefined, { onError: () => setIsPublishModalOpen(false) });
  }

  const actions = (
    <>
      <PermissionGate requires="workflow:write" fallback="hidden">
        <Button variant="quiet" disabled={!dirty || busy} onClick={handleDiscard}>
          Discard
        </Button>
      </PermissionGate>
      <Button variant="outline" disabled={busy} onClick={() => compileText()}>
        {validateMutation.isPending ? 'Validating…' : 'Validate'}
      </Button>
      <PermissionGate requires="workflow:write" fallback="hidden">
        <Button variant="outline" disabled={!dirty || busy} onClick={handleSave}>
          {saveMutation.isPending ? 'Saving…' : 'Save draft'}
        </Button>
      </PermissionGate>
      <PermissionGate requires="workflow:publish" fallback="hidden">
        <Button variant="primary" disabled={busy || dirty} onClick={handlePublish}>
          Publish
        </Button>
      </PermissionGate>
      <PermissionGate requires="workflow:write" fallback="hidden">
        <DeleteDraftAction disabled={busy} onConfirm={() => deleteMutation.mutate()} />
      </PermissionGate>
    </>
  );

  return (
    <>
      {renderHeader({
        name: draft.name,
        actions,
        note: dirty ? (
          <span className="text-fg-1">Unsaved changes · save to publish</span>
        ) : (
          `Editing · draft saved ${formatDateTime(draft.updatedAt)}`
        ),
      })}
      <ValidationResult outcome={outcome} failedStep={failure?.step ?? null} />
      <VersionTabs
        value={view ?? 'authored'}
        onValueChange={setView}
        keepJsonMounted
        canvas={
          <DraftCanvas
            text={text}
            failure={failure}
            onChange={handleChange}
            onUndo={handleUndo}
            onRedo={handleRedo}
            canUndo={editHistory.canUndo}
            canRedo={editHistory.canRedo}
            readOnly={!canWrite}
          />
        }
        json={
          <JsonEditor
            value={text}
            onChange={handleChange}
            readOnly={!canWrite}
            label="Workflow document (JSON)"
          />
        }
        graph={
          <DraftGraph
            workflowId={workflowId}
            outcome={outcome}
            requestedStep={step}
            onCompile={compileForGraph}
            onSelectStep={setStep}
            onShowJson={() => setView('json')}
            onRetry={() => setOutcome(null)}
          />
        }
      />
      <UnsavedChangesGuard when={dirty} isWritten={isWritten} />
      <PublishDraftDialog
        open={isPublishModalOpen}
        onOpenChange={setIsPublishModalOpen}
        workflowId={workflowId}
        name={draft.name}
        version={version}
        isPending={publishMutation.isPending}
        onConfirm={handleConfirmPublish}
        connectorNotes={pinnedDefinition ? describePublishConnectorNotes(pinnedDefinition) : []}
      />
    </>
  );
}
