import { ApiProperty } from '@nestjs/swagger';
import { IsUUID } from 'class-validator';

/** The path of one business: a malformed id is a validation error, not a query the database rejects. */
export class BusinessIdParamsDto {
  @ApiProperty({ format: 'uuid', description: "The business's id." })
  @IsUUID()
  id!: string;
}
