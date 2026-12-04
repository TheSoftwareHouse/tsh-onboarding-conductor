import { Body, Controller, Get, Param, Patch, Query, Req } from '@nestjs/common';
import { ApiOkResponse, ApiOperation, ApiParam, ApiTags } from '@nestjs/swagger';
import { AdminRoute } from '../auth/admin-route.decorator';
import { resolveOperatorId, type AdminAuthenticatedRequest } from '../auth/admin-session.guard';
import { CustomerExternalIdTakenException } from '../onboardings/errors/customer-external-id-taken.exception';
import { CustomerNotFoundException } from '../onboardings/errors/customer-not-found.exception';
import { ApiErrorResponses, VALIDATION_ERROR } from '../openapi/api-error-responses.decorator';
import { API_TAGS } from '../openapi/openapi.constants';
import { toPaginatedMeta } from '../pagination';
import { CustomersService } from './customers.service';
import { CustomerIdParamsDto } from './dto/customer-id.params.dto';
import {
  ListCustomersResponseDto,
  toCustomerListItemResponse,
} from './dto/customer-list-item.response.dto';
import { CustomerResponseDto, toCustomerResponse } from './dto/customer.response.dto';
import { ListCustomersQueryDto } from './dto/list-customers.query.dto';
import { UpdateCustomerRequestDto } from './dto/update-customer.request.dto';

/**
 * Admin surface for the organization's customers: read one, find one by its external ID, and set,
 * change or clear that ID. Every route is guarded; API-key access for integrators is a later
 * story (ADR 0059).
 */
@ApiTags(API_TAGS.adminCustomers.name)
@Controller('v1/admin/customers')
export class CustomersController {
  constructor(private readonly customersService: CustomersService) {}

  @Get()
  @AdminRoute({ resource: 'customer', action: 'read' })
  @ApiOperation({
    operationId: 'listCustomers',
    summary: 'List customers',
    description:
      "One page of the organization's customers, newest first. Each item carries " +
      '`latestOnboarding`, the newest onboarding of the customer whatever its status, or `null`. ' +
      'With `externalId`, the page holds the customer holding that external ID, or nothing. With ' +
      '`search`, it holds the customer whose id is exactly that text and the customers whose ' +
      'external ID contains it, ignoring case.',
  })
  @ApiOkResponse({ type: ListCustomersResponseDto, description: 'One page of customers.' })
  @ApiErrorResponses(VALIDATION_ERROR)
  async list(@Query() query: ListCustomersQueryDto): Promise<ListCustomersResponseDto> {
    const result = await this.customersService.list(query);

    return {
      items: result.items.map(({ customer, latestOnboarding }) =>
        toCustomerListItemResponse(customer, latestOnboarding),
      ),
      meta: toPaginatedMeta(result),
    };
  }

  @Get(':id')
  @AdminRoute({ resource: 'customer', action: 'read' })
  @ApiOperation({
    operationId: 'getCustomer',
    summary: 'Read one customer',
    description:
      "The customer with its external ID. An unknown id and another organization's id answer " +
      'the same `404`.',
  })
  @ApiParam({ name: 'id', format: 'uuid', description: 'The customer id.' })
  @ApiOkResponse({ type: CustomerResponseDto, description: 'The customer.' })
  @ApiErrorResponses(VALIDATION_ERROR, CustomerNotFoundException)
  async get(@Param() { id }: CustomerIdParamsDto): Promise<CustomerResponseDto> {
    return toCustomerResponse(await this.customersService.get(id));
  }

  @Patch(':id')
  @AdminRoute({ resource: 'customer', action: 'write' })
  @ApiOperation({
    operationId: 'updateCustomer',
    summary: "Set, change or clear a customer's external ID",
    description:
      '`externalId` is required: a string sets or changes the ID, `null` clears it, and an empty ' +
      'string is refused. Setting the value the customer already holds changes nothing and ' +
      "writes no audit row. A change also rewrites the copy on the customer's unfinished " +
      'onboardings in the same transaction; finished onboardings keep the value they ran with. ' +
      'The change is audited as `customer.external_id_changed`.',
  })
  @ApiParam({ name: 'id', format: 'uuid', description: 'The customer id.' })
  @ApiOkResponse({ type: CustomerResponseDto, description: 'The updated customer.' })
  @ApiErrorResponses(VALIDATION_ERROR, CustomerNotFoundException, CustomerExternalIdTakenException)
  async update(
    @Param() { id }: CustomerIdParamsDto,
    @Body() dto: UpdateCustomerRequestDto,
    @Req() request: AdminAuthenticatedRequest,
  ): Promise<CustomerResponseDto> {
    const customer = await this.customersService.updateExternalId(
      id,
      dto.externalId,
      resolveOperatorId(request.adminSession),
    );

    return toCustomerResponse(customer);
  }
}
