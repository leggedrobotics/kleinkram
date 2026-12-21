import { ApiOkResponse } from '@/decorators';
import { MetadataService } from '@/services/metadata.service';
import { DeleteMetadataDto } from '@kleinkram/api-dto';
import { Controller, Delete } from '@nestjs/common';
import { ParameterUuid } from '../../validation/parameter-decorators';
import { AddUser, AuthHeader } from '../auth/parameter-decorator';
import { CanDeleteMetadata } from '../auth/roles.decorator';

@Controller('metadata')
export class MetadataController {
    constructor(private readonly metadataService: MetadataService) {}

    @Delete(':uuid')
    @CanDeleteMetadata()
    @ApiOkResponse({
        type: DeleteMetadataDto,
    })
    async deleteMetadata(
        @ParameterUuid('uuid') uuid: string,
        @AddUser() user: AuthHeader,
    ): Promise<DeleteMetadataDto> {
        return this.metadataService.deleteMetadata(uuid, user.user);
    }
}
