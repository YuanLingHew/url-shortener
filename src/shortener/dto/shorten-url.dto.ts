import { Transform } from 'class-transformer';
import { IsNotEmpty, IsString, IsUrl, MaxLength } from 'class-validator';

/** Request body for `POST /shorten_url/` (DESIGN.md §5 step 1). */
export class ShortenUrlDto {
  // trim before validating; leave non-strings alone so @IsString reports them
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim() : value,
  )
  @IsString()
  @IsNotEmpty()
  @MaxLength(2048)
  @IsUrl(
    {
      protocols: ['http', 'https'],
      require_protocol: true,
      require_tld: true,
      disallow_auth: true,
    },
    {
      message:
        'url must be an http(s) URL with a domain and no embedded credentials',
    },
  )
  url!: string;
}
