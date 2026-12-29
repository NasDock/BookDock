import { Module } from '@nestjs/common';
import { PlayEventController } from './play-event.controller';
import { PlayEventService } from './play-event.service';

@Module({
  controllers: [PlayEventController],
  providers: [PlayEventService],
  exports: [PlayEventService],
})
export class PlayEventModule {}
