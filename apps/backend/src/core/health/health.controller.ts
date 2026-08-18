import { Controller, Get, Inject } from '@nestjs/common';
import { Pool } from 'pg';
import { ServiceUnavailableError } from '../errors/app-error';

@Controller('health')
export class HealthController {
  constructor(@Inject('APP_POOL') private readonly pool: Pool) {}

  @Get()
  async health(): Promise<{ status: string }> {
    try {
      await this.pool.query('SELECT 1');
    } catch {
      throw new ServiceUnavailableError('DB_UNAVAILABLE', 'Database unreachable');
    }
    return { status: 'ok' };
  }
}
