import {
  ArrayMaxSize,
  IsArray,
  IsEmail,
  IsOptional,
  IsString,
  IsUUID,
  Length,
  MaxLength,
  MinLength,
} from 'class-validator';

export class AcceptInviteDto {
  @IsString()
  @MaxLength(512)
  token!: string;

  /**
   * Minimum length is the primary control; complexity rules push users toward
   * predictable substitutions. The PRD sets no password policy, so this is a
   * defensible default to revisit if one is specified.
   */
  @IsString()
  @MinLength(12)
  @MaxLength(256)
  password!: string;
}

export class StaffLoginDto {
  @IsEmail()
  @MaxLength(320)
  email!: string;

  @IsString()
  @MaxLength(256)
  password!: string;
}

export class MfaVerifyDto {
  @IsString()
  @Length(6, 6)
  code!: string;
}

export class InviteStaffDto {
  @IsEmail()
  @MaxLength(320)
  email!: string;

  @IsString()
  @MaxLength(120)
  name!: string;

  @IsString()
  @MaxLength(64)
  role_key!: string;

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(50)
  // No version argument: identifiers across this system are UUIDv7, which a
  // version-4 assertion would reject outright.
  @IsUUID(undefined, { each: true })
  location_ids?: string[];
}

export class ChangeStatusDto {
  @IsOptional()
  @IsString()
  @MaxLength(500)
  reason?: string;
}

export class SetRoleDto {
  @IsString()
  @MaxLength(64)
  role_key!: string;

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(50)
  // No version argument: identifiers across this system are UUIDv7, which a
  // version-4 assertion would reject outright.
  @IsUUID(undefined, { each: true })
  location_ids?: string[];
}
