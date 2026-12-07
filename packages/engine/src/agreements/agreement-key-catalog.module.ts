import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { OrganizationsModule } from '../organizations/organizations.module';
import { AgreementKeyCatalog } from './agreement-key-catalog';
import { AgreementsRepository } from './agreements.repository';
import { AgreementEntity } from './entity/agreement.entity';
import { AgreementVersionEntity } from './entity/agreement-version.entity';

/** The agreement families and their lookup, below both the agreements and workflows modules so neither imports the other's ring. */
@Module({
  imports: [
    OrganizationsModule,
    TypeOrmModule.forFeature([AgreementEntity, AgreementVersionEntity]),
  ],
  providers: [AgreementsRepository, AgreementKeyCatalog],
  // The repository is for AgreementsModule only; the workflows side reads through AgreementKeyCatalog.
  exports: [AgreementsRepository, AgreementKeyCatalog],
})
export class AgreementKeyCatalogModule {}
