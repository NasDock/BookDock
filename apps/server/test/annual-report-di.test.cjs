'use strict';

/**
 * 回归护栏：PlayEventModule / AnnualReportModule 必须显式导入 DatabaseModule。
 * DatabaseModule 不是 @Global，漏导入时 Nest 启动会直接报
 * "Nest can't resolve dependencies of the PlayEventService (?)"（2026-12-29 实测 P0）。
 */
const test = require('node:test');
const assert = require('node:assert/strict');

const { PlayEventModule } = require('../dist/modules/play-event/play-event.module.js');
const { AnnualReportModule } = require('../dist/modules/annual-report/annual-report.module.js');
const { DatabaseModule } = require('../dist/config/database.module.js');

function importsOf(moduleClass) {
  return Reflect.getMetadata('imports', moduleClass) || [];
}

test('PlayEventModule 显式导入 DatabaseModule', () => {
  assert.ok(importsOf(PlayEventModule).includes(DatabaseModule));
});

test('AnnualReportModule 显式导入 DatabaseModule', () => {
  assert.ok(importsOf(AnnualReportModule).includes(DatabaseModule));
});
