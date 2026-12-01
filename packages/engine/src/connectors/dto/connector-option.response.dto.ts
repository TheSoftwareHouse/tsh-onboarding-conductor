import { ApiProperty } from '@nestjs/swagger';
import { type ConnectorType } from '@tsh/ddl-schema';
import { CONNECTOR_TYPE_ENUM } from '../../openapi/api-enums';
import type { ConnectorOptionView } from '../connector-settings-admin.service';

export class ConnectorOptionResponseDto {
  @ApiProperty({ description: "The connector's own identifier.", example: 'twilio_sms_otp' })
  id!: string;

  @ApiProperty({ example: 'Twilio Verify' })
  name!: string;

  @ApiProperty({
    ...CONNECTOR_TYPE_ENUM,
    description: "The capability class, drawn from the same set a workflow's connector `type` is.",
  })
  type!: ConnectorType;

  @ApiProperty({ description: 'True when every required key resolves to a value.' })
  configured!: boolean;
}

export class ConnectorOptionsListResponseDto {
  @ApiProperty({ type: () => ConnectorOptionResponseDto, isArray: true })
  connectors!: ConnectorOptionResponseDto[];
}

export function toConnectorOptionResponse(view: ConnectorOptionView): ConnectorOptionResponseDto {
  return { id: view.id, name: view.name, type: view.type, configured: view.configured };
}
