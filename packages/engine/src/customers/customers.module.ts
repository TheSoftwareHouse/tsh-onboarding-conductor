import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { AuditModule } from '../audit/audit.module';
import { AuthModule } from '../auth/auth.module';
import { OrganizationsModule } from '../organizations/organizations.module';
import { WorkflowsModule } from '../workflows/workflows.module';
import { CustomersController } from './customers.controller';
import { CustomersRepository } from './customers.repository';
import { CustomersService } from './customers.service';
import { CustomerEntity } from './entity/customer.entity';

@Module({
  imports: [
    AuditModule,
    AuthModule,
    OrganizationsModule,
    TypeOrmModule.forFeature([CustomerEntity]),
    WorkflowsModule,
  ],
  controllers: [CustomersController],
  providers: [CustomersRepository, CustomersService],
  exports: [CustomersRepository],
})
export class CustomersModule {}
