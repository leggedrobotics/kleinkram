import { ApiProperty } from '@nestjs/swagger';
import { IsEmail } from 'class-validator';

/** Body of `PUT /users/:uuid/email`. */
export class ChangeUserEmailDto {
    @ApiProperty({
        description:
            'The new email address of the user. It decides the affiliation groups, and the next sign-in needs a provider account where it is verified.',
        example: 'jane.doe@example.com',
    })
    @IsEmail()
    email!: string;
}
