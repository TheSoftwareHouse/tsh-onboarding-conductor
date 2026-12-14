import { ApiProperty } from '@nestjs/swagger';
import { PaginatedMetaResponseDto } from '../../pagination';
import { BusinessResponseDto } from './business.response.dto';

/** One page of businesses, newest first. Mirrors the envelope every other paginated admin list uses. */
export class ListBusinessesResponseDto {
  @ApiProperty({ type: () => BusinessResponseDto, isArray: true })
  items!: BusinessResponseDto[];

  @ApiProperty({ type: () => PaginatedMetaResponseDto })
  meta!: PaginatedMetaResponseDto;
}
