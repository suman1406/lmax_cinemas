import { INestApplication, ValidationPipe } from '@nestjs/common';
import { AppExceptionFilter } from './core/errors/app-exception.filter';

/**
 * App configuration shared between main.ts and the test harness so HTTP tests
 * exercise the exact production pipeline.
 */
export function configureApp(app: INestApplication): INestApplication {
  app.useGlobalPipes(
    new ValidationPipe({
      whitelist: true,
      forbidNonWhitelisted: true,
      transform: true,
    }),
  );
  app.useGlobalFilters(new AppExceptionFilter());
  return app;
}
