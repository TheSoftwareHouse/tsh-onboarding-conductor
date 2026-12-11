import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { AuditModule } from '../audit/audit.module';
import { AuthModule } from '../auth/auth.module';
import { OrganizationsModule } from '../organizations/organizations.module';
import { WorkflowsModule } from '../workflows/workflows.module';
import { CustomerDataDeliveriesRepository } from './customer-data-deliveries.repository';
import { CustomersController } from './customers.controller';
import { CustomersRepository } from './customers.repository';
import { CustomersService } from './customers.service';
import { CustomerDataDeliveryEntity } from './entity/customer-data-delivery.entity';
import { CustomerEntity } from './entity/customer.entity';

@Module({
  imports: [
    AuditModule,
    AuthModule,
    OrganizationsModule,
    TypeOrmModule.forFeature([CustomerEntity, CustomerDataDeliveryEntity]),
    WorkflowsModule,
  ],
  controllers: [CustomersController],
  providers: [CustomerDataDeliveriesRepository, CustomersRepository, CustomersService],
  exports: [CustomerDataDeliveriesRepository, CustomersRepository],
})
export class CustomersModule {}
