import { Body, Controller, Get, HttpStatus, Param, Patch, Query, Req } from '@nestjs/common';
import { ApiOkResponse, ApiOperation, ApiParam, ApiTags } from '@nestjs/swagger';
import { AdminOrganization } from '../auth/admin-organization.decorator';
import { AdminRoute } from '../auth/admin-route.decorator';
import { resolveOperatorId, type AdminAuthenticatedRequest } from '../auth/admin-session.guard';
import { CustomerExternalIdTakenException } from '../onboardings/errors/customer-external-id-taken.exception';
import { CustomerNotFoundException } from '../onboardings/errors/customer-not-found.exception';
import {
  ApiErrorResponses,
  VALIDATION_ERROR,
  frameworkError,
} from '../openapi/api-error-responses.decorator';
import { API_TAGS } from '../openapi/openapi.constants';
import { toPaginatedMeta } from '../pagination';
import { CustomersService } from './customers.service';
import { CustomerIdParamsDto } from './dto/customer-id.params.dto';
import {
  ListCustomerAgreementsResponseDto,
  toCustomerAgreementResponse,
} from './dto/customer-agreement.response.dto';
import { CustomerDataResponseDto } from './dto/customer-data.response.dto';
import {
  ListCustomerOnboardingsResponseDto,
  toCustomerOnboardingResponse,
} from './dto/customer-onboarding.response.dto';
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
 * story (ADR 0061).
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
  async list(
    @AdminOrganization() organizationId: string,
    @Query() query: ListCustomersQueryDto,
  ): Promise<ListCustomersResponseDto> {
    const result = await this.customersService.list(organizationId, query);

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
  async get(
    @AdminOrganization() organizationId: string,
    @Param() { id }: CustomerIdParamsDto,
  ): Promise<CustomerResponseDto> {
    return toCustomerResponse(await this.customersService.get(organizationId, id));
  }

  @Get(':id/onboardings')
  @AdminRoute({ resource: 'customer', action: 'read' })
  @ApiOperation({
    operationId: 'listCustomerOnboardings',
    summary: "List a customer's onboardings",
    description:
      'Every onboarding run for the customer, newest first, with its workflow, version and ' +
      "status. Not paginated. An unknown id and another organization's id answer the same `404`.",
  })
  @ApiParam({ name: 'id', format: 'uuid', description: 'The customer id.' })
  @ApiOkResponse({
    type: ListCustomerOnboardingsResponseDto,
    description: "The customer's onboardings.",
  })
  @ApiErrorResponses(VALIDATION_ERROR, CustomerNotFoundException)
  async listOnboardings(
    @AdminOrganization() organizationId: string,
    @Param() { id }: CustomerIdParamsDto,
  ): Promise<ListCustomerOnboardingsResponseDto> {
    const rows = await this.customersService.listOnboardings(organizationId, id);

    return { items: rows.map(toCustomerOnboardingResponse) };
  }

  @Get(':id/agreements')
  @AdminRoute({ resource: 'customer', action: 'read' })
  @ApiOperation({
    operationId: 'listCustomerAgreements',
    summary: 'List the agreements a customer accepted',
    description:
      'One row per agreement version the customer accepted, newest acceptance first, each with ' +
      'its own acceptance date and the onboarding it was accepted in. Links that are still ' +
      "pending are not returned. An unknown id and another organization's id answer the same " +
      '`404`.',
  })
  @ApiParam({ name: 'id', format: 'uuid', description: 'The customer id.' })
  @ApiOkResponse({
    type: ListCustomerAgreementsResponseDto,
    description: 'The accepted agreement versions.',
  })
  @ApiErrorResponses(VALIDATION_ERROR, CustomerNotFoundException)
  async listAgreements(
    @AdminOrganization() organizationId: string,
    @Param() { id }: CustomerIdParamsDto,
  ): Promise<ListCustomerAgreementsResponseDto> {
    const rows = await this.customersService.listAgreements(organizationId, id);

    return { items: rows.map(toCustomerAgreementResponse) };
  }

  @Get(':id/data')
  @AdminRoute({ resource: 'customer', action: 'read' })
  @ApiOperation({
    operationId: 'getCustomerData',
    summary: 'Read the data collected about a customer',
    description:
      'The data the Conductor keeps on the customer (`keptData`, `null` when nothing is kept) and ' +
      "the data each of the customer's onboardings collected, newest onboarding first: the " +
      'fields the workflow declares, in step order, and `otherData` for keys it does not. The ' +
      'values are personal data. Every call is audited as `customer.data_read`, with the ' +
      'operator, the customer and the onboarding ids but no values, and the audit row is ' +
      'written before any data is returned: when it cannot be written, the call fails. A ' +
      "customer without onboardings is audited too. An unknown id and another organization's id " +
      'answer the same `404`.',
  })
  @ApiParam({ name: 'id', format: 'uuid', description: 'The customer id.' })
  @ApiOkResponse({ type: CustomerDataResponseDto, description: 'The collected data.' })
  @ApiErrorResponses(
    VALIDATION_ERROR,
    CustomerNotFoundException,
    frameworkError(
      HttpStatus.INTERNAL_SERVER_ERROR,
      'The stored data could not be decrypted, or the workflow definition failed to resolve. ' +
        'Framework envelope, no `code`.',
    ),
  )
  async readData(
    @AdminOrganization() organizationId: string,
    @Param() { id }: CustomerIdParamsDto,
    @Req() request: AdminAuthenticatedRequest,
  ): Promise<CustomerDataResponseDto> {
    return this.customersService.readData(
      organizationId,
      id,
      resolveOperatorId(request.adminSession),
    );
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
    @AdminOrganization() organizationId: string,
    @Param() { id }: CustomerIdParamsDto,
    @Body() dto: UpdateCustomerRequestDto,
    @Req() request: AdminAuthenticatedRequest,
  ): Promise<CustomerResponseDto> {
    const customer = await this.customersService.updateExternalId(
      organizationId,
      id,
      dto.externalId,
      resolveOperatorId(request.adminSession),
    );

    return toCustomerResponse(customer);
  }
}
