import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { BusinessesRepository } from './businesses.repository';
import { BusinessEntity } from './entity/business.entity';

@Module({
  imports: [TypeOrmModule.forFeature([BusinessEntity])],
  providers: [BusinessesRepository],
  exports: [BusinessesRepository],
})
export class BusinessesModule {}
