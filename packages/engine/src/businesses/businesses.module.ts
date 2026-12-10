import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { AuditModule } from '../audit/audit.module';
import { AuthModule } from '../auth/auth.module';
import { OrganizationsModule } from '../organizations/organizations.module';
import { BusinessesController } from './businesses.controller';
import { BusinessesRepository } from './businesses.repository';
import { BusinessesService } from './businesses.service';
import { BusinessEntity } from './entity/business.entity';

@Module({
  imports: [
    AuditModule,
    AuthModule,
    OrganizationsModule,
    TypeOrmModule.forFeature([BusinessEntity]),
  ],
  controllers: [BusinessesController],
  providers: [BusinessesRepository, BusinessesService],
  exports: [BusinessesRepository],
})
export class BusinessesModule {}
