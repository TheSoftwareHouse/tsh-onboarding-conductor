import { ApiProperty } from '@nestjs/swagger';

export class AdminSessionDto {
  @ApiProperty({
    type: String,
    nullable: true,
    description: 'The signed-in operator. `null` only when `ADMIN_AUTH_ENABLED=false`.',
  })
  userId!: string | null;

  @ApiProperty({ type: String, nullable: true, description: "The operator's email address." })
  email!: string | null;

  @ApiProperty({
    type: String,
    nullable: true,
    example: 'superadmin',
    description: "The operator's platform role, `superadmin` or `null`.",
  })
  platformRole!: string | null;

  @ApiProperty({
    type: String,
    nullable: true,
    description: "The session's active organization, or `null` when it has none.",
  })
  organizationId!: string | null;

  @ApiProperty({
    type: String,
    enum: ['admin', 'manager'],
    nullable: true,
    description: "The operator's role in the active organization, or `null` without one.",
  })
  organizationRole!: 'admin' | 'manager' | null;

  @ApiProperty({
    type: [String],
    example: ['workflow:read', 'workflow:publish', 'member:update'],
    description:
      "`resource:action` statements the active organization's role holds, engine and organization " +
      'management alike. Empty without an active organization. No superadmin rule is applied: a ' +
      'superadmin holds only what their own organization role grants; with ' +
      '`ADMIN_AUTH_ENABLED=false` every engine statement is listed.',
  })
  permissions!: string[];

  @ApiProperty({
    type: Boolean,
    description:
      'Whether the operator must replace a password they did not choose before anything else: ' +
      'every other admin route answers 403 `ADMIN_PASSWORD_CHANGE_REQUIRED` until they do. ' +
      '`false` when `ADMIN_AUTH_ENABLED=false`.',
  })
  passwordChangeRequired!: boolean;
}
