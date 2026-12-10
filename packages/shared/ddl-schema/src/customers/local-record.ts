export const LOCAL_RECORD_VALUES = ['full', 'essentials'] as const;
export type LocalRecord = (typeof LOCAL_RECORD_VALUES)[number];
/** Must match the `DEFAULT` of `organization_settings.local_record` (migration 0008). */
export const DEFAULT_LOCAL_RECORD: LocalRecord = 'full';
