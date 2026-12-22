import { Controller, Get, Header, HttpCode, HttpStatus, Post, Req } from '@nestjs/common';
import { ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import { AdminRoute } from '../auth/admin-route.decorator';
import { resolveOperatorId, type AdminAuthenticatedRequest } from '../auth/admin-session.guard';
import { API_TAGS } from '../openapi/openapi.constants';
import { RevealedSigningSecretResponseDto } from './dto/revealed-signing-secret.response.dto';
import { SigningSecretResponseDto } from './dto/signing-secret.response.dto';
import { SigningSecretsService } from './signing-secrets.service';

/** Admin surface for the outbound signing secret. Acts on the default organization (ADR 0065). */
@ApiTags(API_TAGS.adminSigningSecret.name)
@Controller('v1/admin/organization/signing-secret')
export class SigningSecretsController {
  constructor(private readonly signingSecretsService: SigningSecretsService) {}

  @Get()
  @AdminRoute({ resource: 'signingSecret', action: 'read' })
  @ApiOperation({
    operationId: 'getSigningSecret',
    summary: "Read the signing secret's metadata",
    description: 'Never returns the secret value; use the reveal route for that.',
  })
  @ApiOkResponse({
    type: SigningSecretResponseDto,
    description:
      'When the secret was created and rotated, and when the previous one stops signing.',
  })
  async get(): Promise<SigningSecretResponseDto> {
    return this.signingSecretsService.getMetadata();
  }

  @Post('reveal')
  @HttpCode(HttpStatus.OK)
  @Header('Cache-Control', 'no-store')
  @AdminRoute({ resource: 'signingSecret', action: 'read' })
  @ApiOperation({
    operationId: 'revealSigningSecret',
    summary: 'Reveal the signing secret',
    description:
      'Returns the secret value. Each call is audited as `signing_secret.revealed`; the audit ' +
      'row never holds the value. The response is not cacheable.',
  })
  @ApiOkResponse({
    type: RevealedSigningSecretResponseDto,
    description: 'The current secret and, while a rotation window is open, when it ends.',
  })
  async reveal(
    @Req() request: AdminAuthenticatedRequest,
  ): Promise<RevealedSigningSecretResponseDto> {
    return this.signingSecretsService.reveal(resolveOperatorId(request.adminSession));
  }

  @Post('rotate')
  @HttpCode(HttpStatus.OK)
  @AdminRoute({ resource: 'signingSecret', action: 'write' })
  @ApiOperation({
    operationId: 'rotateSigningSecret',
    summary: 'Rotate the signing secret',
    description:
      'Creates a new secret. The previous one keeps signing alongside it until `previousExpiresAt`, ' +
      'so receivers can switch without a gap. Rotating again while that window is open drops the ' +
      'oldest secret immediately. Audited as `signing_secret.rotated`.',
  })
  @ApiOkResponse({
    type: SigningSecretResponseDto,
    description: 'The metadata after the rotation.',
  })
  async rotate(@Req() request: AdminAuthenticatedRequest): Promise<SigningSecretResponseDto> {
    return this.signingSecretsService.rotate(resolveOperatorId(request.adminSession));
  }
}
