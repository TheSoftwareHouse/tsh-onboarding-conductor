import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { AuditModule } from '../audit/audit.module';
import { AuthModule } from '../auth/auth.module';
import { OrganizationsModule } from '../organizations/organizations.module';
import { OrganizationSigningSecretEntity } from './entity/organization-signing-secret.entity';
import { SigningSecretsController } from './signing-secrets.controller';
import { OutboundSigner } from './outbound-signer';
import { SigningSecretsRepository } from './signing-secrets.repository';
import { SigningSecretsService } from './signing-secrets.service';

@Module({
  controllers: [SigningSecretsController],
  imports: [
    AuditModule,
    AuthModule,
    OrganizationsModule,
    TypeOrmModule.forFeature([OrganizationSigningSecretEntity]),
  ],
  providers: [SigningSecretsRepository, SigningSecretsService, OutboundSigner],
  exports: [OutboundSigner],
})
export class SigningSecretsModule {}
