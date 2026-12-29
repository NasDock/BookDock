import { Module } from '@nestjs/common';
import { DatabaseModule } from '../../config/database.module';
import { AuthModule } from '../auth/auth.module';
import { PlayEventController } from './play-event.controller';
import { PlayEventService } from './play-event.service';

@Module({
  imports: [DatabaseModule, AuthModule],
  controllers: [PlayEventController],
  providers: [PlayEventService],
  exports: [PlayEventService],
})
export class PlayEventModule {}
