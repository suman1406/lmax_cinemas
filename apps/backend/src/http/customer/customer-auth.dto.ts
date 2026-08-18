import { IsIn, IsOptional, IsString, Length, MaxLength } from 'class-validator';

export class OtpRequestDto {
  @IsIn(['PHONE', 'EMAIL'])
  kind!: 'PHONE' | 'EMAIL';

  @IsString()
  @MaxLength(320)
  identifier!: string;
}

export class OtpVerifyDto {
  @IsIn(['PHONE', 'EMAIL'])
  kind!: 'PHONE' | 'EMAIL';

  @IsString()
  @MaxLength(320)
  identifier!: string;

  @IsString()
  @Length(6, 6)
  code!: string;
}

export class RefreshDto {
  @IsString()
  @MaxLength(512)
  refresh_token!: string;
}

export class UpdateProfileDto {
  @IsOptional()
  @IsString()
  @MaxLength(120)
  display_name?: string;
}
