import { ApiProperty } from '@nestjs/swagger';
import { IsUUID } from 'class-validator';

/** The path of one customer: a malformed id is a validation error, not a query the database rejects. */
export class CustomerIdParamsDto {
  @ApiProperty({ format: 'uuid', description: "The customer's id." })
  @IsUUID()
  id!: string;
}
