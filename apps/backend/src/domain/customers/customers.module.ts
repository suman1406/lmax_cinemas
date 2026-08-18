import { Module } from '@nestjs/common';
import { CustomerAuthController } from '../../http/customer/customer-auth.controller';
import { CustomerMeController } from '../../http/customer/customer-me.controller';
import { CustomerAuthService } from './customer-auth.service';
import { CustomerService } from './customer.service';

@Module({
  controllers: [CustomerAuthController, CustomerMeController],
  providers: [CustomerAuthService, CustomerService],
  exports: [CustomerAuthService, CustomerService],
})
export class CustomersModule {}
