-- CreateTable
-- 年度报告播放入口：append-only，零外键、无 REFERENCES 子句。
CREATE TABLE "play_events" (
    "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
    "userId" TEXT NOT NULL,
    "eventUuid" TEXT NOT NULL,
    "trackId" TEXT,
    "albumId" TEXT,
    "artistId" TEXT,
    "trackName" TEXT NOT NULL DEFAULT '',
    "artistName" TEXT,
    "albumName" TEXT,
    "trackType" TEXT NOT NULL DEFAULT 'READING',
    "duration" INTEGER,
    "cover" TEXT,
    "playedMs" INTEGER NOT NULL DEFAULT 0,
    "startedAt" DATETIME NOT NULL,
    "endedAt" DATETIME NOT NULL,
    "progressStart" INTEGER NOT NULL DEFAULT 0,
    "progressEnd" INTEGER NOT NULL DEFAULT 0,
    "completed" BOOLEAN NOT NULL DEFAULT false,
    "deviceId" TEXT,
    "deviceName" TEXT,
    "platform" TEXT,
    "clientType" TEXT,
    "source" TEXT NOT NULL DEFAULT 'bookdock',
    "isSyncMode" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- CreateIndex
CREATE UNIQUE INDEX "play_events_userId_eventUuid_key" ON "play_events"("userId", "eventUuid");

-- CreateIndex
CREATE INDEX "play_events_userId_startedAt_idx" ON "play_events"("userId", "startedAt");

-- CreateIndex
CREATE INDEX "play_events_userId_trackId_startedAt_idx" ON "play_events"("userId", "trackId", "startedAt");

-- CreateIndex
CREATE INDEX "play_events_userId_albumId_idx" ON "play_events"("userId", "albumId");

-- CreateIndex
CREATE INDEX "play_events_userId_artistId_idx" ON "play_events"("userId", "artistId");
