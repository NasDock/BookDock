// [API 23+] screens/AnnualReportScreen.ets — 年度阅读/听书报告（竖向 Swiper 分页）
import { AnnualReport } from '../model/ApiModels';
import {
  AnnualPageModel,
  AnnualRankRow,
  AnnualStatItem,
  AnnualBarModel,
  AnnualHBarModel,
  AnnualHighlightModel,
  buildAnnualReportPages,
  annualFormatDuration
} from '../model/AnnualReportModel';
import { getApiClient } from '../network/ApiClient';
import { popRoute } from '../router/AppRouter';
import { ensurePlayEventRecorder } from '../services/PlayEventRecorder';

const ANNUAL_PALETTES: string[][] = [
  ['#1b1430', '#4c2a85', '#fff7ed', '#d9c9ff', '#8b7bb8', '#f4b860', '#3a2a66', '#f4b860', '#3a2f5c', '#120c22'],
  ['#fff1f2', '#ffd6de', '#3f1d2b', '#8a5568', '#b99aa7', '#e05b7a', '#ffd9e1', '#e05b7a', '#f3c8d3', '#2a0e18'],
  ['#eefdf5', '#c9f5df', '#123a2c', '#4f7d6d', '#93b8ab', '#2f9e6e', '#d5f4e4', '#2f9e6e', '#c5e8d8', '#0b2a1f'],
  ['#eff7ff', '#d3e9ff', '#14304a', '#5a7893', '#9db9cf', '#3b82c4', '#d9ecff', '#3b82c4', '#c7dff2', '#0b2033'],
  ['#fffbeb', '#fff0b8', '#3d2f0a', '#857034', '#c0ae7d', '#c9941a', '#fff2c9', '#d5a21f', '#eadcab', '#2a1f03'],
  ['#f5f0ff', '#e2d4ff', '#2d1e4d', '#6f5c92', '#b3a3cc', '#7c5cc4', '#e7dcff', '#7c5cc4', '#d8c9ee', '#1c1033'],
  ['#fff4ed', '#ffdcc9', '#4a2618', '#93634e', '#c4a091', '#e07a4f', '#ffe1d1', '#e07a4f', '#f0c9b8', '#30150c'],
  ['#ecfbfb', '#c8f1f1', '#0f3c3e', '#4c7d7f', '#95babb', '#1a9a9c', '#d2f1f1', '#1a9a9c', '#bfe2e3', '#082628'],
  ['#fdf0f6', '#f9d6e6', '#431b30', '#8f5c76', '#c29caf', '#c95c93', '#fbdbe9', '#c95c93', '#edc2d7', '#2a0e1c'],
  ['#f6f8ee', '#e5edcd', '#2b3517', '#657347', '#a6b08e', '#758c2c', '#e8f0cf', '#758c2c', '#d4ddb9', '#1a210c'],
  ['#f7f2ea', '#eadfcd', '#3d3224', '#83735d', '#b8aa95', '#b4874b', '#efe3d0', '#b4874b', '#dfd2be', '#261e14']
];

@Component
export struct AnnualReportScreen {
  @State private pages: AnnualPageModel[] = [];
  @State private loading: boolean = true;
  @State private errorMessage: string = '';
  @State private currentIndex: number = 0;
  @State private year: number = 2026;

  aboutToAppear(): void {
    this.year = new Date().getFullYear();
    ensurePlayEventRecorder();
    void this.loadReport();
  }

  private async loadReport(): Promise<void> {
    this.loading = true;
    this.errorMessage = '';
    try {
      const tzOffset: number = -new Date().getTimezoneOffset();
      const res = await getApiClient().getAnnualReport(this.year, tzOffset, 20);
      if (!res.success || !res.data) {
        this.errorMessage = res.error ?? res.message ?? '年度报告加载失败';
        return;
      }
      const report: AnnualReport = res.data;
      this.pages = buildAnnualReportPages(report);
    } catch (err) {
      this.errorMessage = '年度报告加载失败';
    } finally {
      this.loading = false;
    }
  }

  private paletteAt(index: number): string[] {
    return ANNUAL_PALETTES[index % ANNUAL_PALETTES.length];
  }

  private maxOf(values: number[]): number {
    let max: number = 1;
    for (const v of values) {
      if (v > max) {
        max = v;
      }
    }
    return max;
  }

  private maxIndex(values: number[]): number {
    let idx: number = 0;
    let max: number = -1;
    for (let i = 0; i < values.length; i++) {
      if (values[i] > max) {
        max = values[i];
        idx = i;
      }
    }
    return idx;
  }

  @Builder
  BackButton(color: string) {
    Row() {
      Text('‹')
        .fontSize(26)
        .fontColor(color)
        .fontWeight(FontWeight.Medium)
      Text('返回')
        .fontSize(14)
        .fontColor(color)
        .margin({ left: 2 })
    }
    .padding({ top: 8, bottom: 8, right: 10 })
    .onClick((): void => {
      popRoute();
    })
  }

  @Builder
  CoverPage(page: AnnualPageModel, index: number) {
    Stack() {
      Column() {}
        .width(320)
        .height(320)
        .borderRadius(160)
        .backgroundColor(this.paletteAt(index)[1])
        .opacity(0.45)
        .offset({ y: -180 })
      Column() {
        Text(page.kicker)
          .fontSize(11)
          .fontColor(this.paletteAt(index)[5])
          .fontWeight(FontWeight.Bold)
          .letterSpacing(3)
          .margin({ bottom: 24 })
        Text(`${page.coverYear}`)
          .fontSize(108)
          .fontWeight(FontWeight.Bold)
          .fontColor(this.paletteAt(index)[2])
        Text(page.coverSubtitle)
          .fontSize(18)
          .fontColor(this.paletteAt(index)[3])
          .margin({ top: 16 })
        Row()
          .width(48)
          .height(1)
          .backgroundColor(this.paletteAt(index)[8])
          .margin({ top: 26 })
        Text(page.footnote)
          .fontSize(10)
          .fontColor(this.paletteAt(index)[4])
          .margin({ top: 26 })
      }
      .width('100%')
      .height('100%')
      .justifyContent(FlexAlign.Center)
      .alignItems(HorizontalAlign.Center)
    }
    .width('100%')
    .height('100%')
    .backgroundColor(this.paletteAt(index)[0])
    .clip(true)
  }

  @Builder
  StatsRow(page: AnnualPageModel, index: number) {
    Row({ space: 8 }) {
      ForEach(page.stats, (stat: AnnualStatItem, i: number): void => {
        Column() {
          Text(stat.value)
            .fontSize(22)
            .fontWeight(FontWeight.Bold)
            .fontColor(this.paletteAt(index)[2])
          Text(stat.label)
            .fontSize(10)
            .fontColor(this.paletteAt(index)[3])
            .margin({ top: 4 })
        }
        .layoutWeight(1)
        .padding({ top: 14, bottom: 14 })
        .borderRadius(14)
        .backgroundColor(this.paletteAt(index)[6])
        .border({ width: 1, color: this.paletteAt(index)[8] })
      }, (stat: AnnualStatItem, i: number): string => `${stat.label}_${i}`)
    }
    .width('100%')
    .margin({ top: 22 })
  }

  @Builder
  BarsChart(page: AnnualPageModel, index: number) {
    Row() {
      ForEach(page.bars.values, (value: number, i: number): void => {
        Column() {
          Row() {}
            .width('70%')
            .height(Math.max(4, (value / this.maxOf(page.bars.values)) * 150))
            .borderRadius(3)
            .backgroundColor(i === page.bars.highlightIndex ? this.paletteAt(index)[5] : this.paletteAt(index)[7])
            .opacity(i === page.bars.highlightIndex ? 1 : 0.3)
          if (i % page.bars.labelStep === 0) {
            Text(page.bars.labels[i])
              .fontSize(9)
              .fontColor(i === page.bars.highlightIndex ? this.paletteAt(index)[5] : this.paletteAt(index)[4])
              .margin({ top: 4 })
              .maxLines(1)
          }
        }
        .layoutWeight(1)
        .justifyContent(FlexAlign.End)
        .alignItems(HorizontalAlign.Center)
      }, (value: number, i: number): string => `bar_${index}_${i}`)
    }
    .width('100%')
    .height(182)
    .alignItems(VerticalAlign.Bottom)
    .margin({ top: 20 })
  }

  @Builder
  HBarsList(page: AnnualPageModel, index: number) {
    Column({ space: 12 }) {
      ForEach(page.hbars, (row: AnnualHBarModel, i: number): void => {
        Row() {
          Text(row.label)
            .width(38)
            .fontSize(13)
            .fontWeight(FontWeight.Medium)
            .fontColor(this.paletteAt(index)[2])
          Stack({ alignContent: Alignment.Start }) {
            Row() {}
              .width('100%')
              .height(9)
              .borderRadius(5)
              .backgroundColor(this.paletteAt(index)[6])
            Row() {}
              .width(`${Math.max(2, (row.value / this.maxOf(page.hbars.map((h: AnnualHBarModel): number => h.value))) * 100)}%`)
              .height(9)
              .borderRadius(5)
              .backgroundColor(i === this.maxIndex(page.hbars.map((h: AnnualHBarModel): number => h.value))
                ? this.paletteAt(index)[5]
                : this.paletteAt(index)[7])
              .opacity(i === this.maxIndex(page.hbars.map((h: AnnualHBarModel): number => h.value)) ? 1 : 0.45)
          }
          .layoutWeight(1)
          .height(9)
          Text(row.valueText)
            .width(78)
            .textAlign(TextAlign.End)
            .fontSize(11)
            .fontColor(this.paletteAt(index)[3])
            .margin({ left: 8 })
        }
        .width('100%')
        .alignItems(VerticalAlign.Center)
      }, (row: AnnualHBarModel, i: number): string => `hbar_${index}_${i}`)
    }
    .width('100%')
    .margin({ top: 18 })
  }

  @Builder
  RankList(page: AnnualPageModel, index: number) {
    Column({ space: 10 }) {
      ForEach(page.ranks, (row: AnnualRankRow, i: number): void => {
        Row() {
          if (row.showIndex) {
            Text(`${i + 1}`)
              .width(26)
              .fontSize(20)
              .fontWeight(FontWeight.Bold)
              .fontColor(i === 0 ? this.paletteAt(index)[5] : this.paletteAt(index)[4])
          }
          if (row.cover.length > 0) {
            Image(row.cover)
              .width(44)
              .height(44)
              .borderRadius(row.roundCover ? 22 : 8)
              .objectFit(ImageFit.Cover)
              .margin({ right: 10 })
          } else {
            Text(row.title.length > 0 ? row.title.slice(0, 1) : '?')
              .width(44)
              .height(44)
              .textAlign(TextAlign.Center)
              .fontSize(18)
              .fontWeight(FontWeight.Bold)
              .fontColor(this.paletteAt(index)[5])
              .backgroundColor(this.paletteAt(index)[6])
              .borderRadius(row.roundCover ? 22 : 8)
              .margin({ right: 10 })
          }
          Column() {
            Text(row.title)
              .fontSize(15)
              .fontWeight(FontWeight.Bold)
              .fontColor(this.paletteAt(index)[2])
              .maxLines(1)
              .textOverflow({ overflow: TextOverflow.Ellipsis })
            if (row.subtitle.length > 0) {
              Text(row.subtitle)
                .fontSize(12)
                .fontColor(this.paletteAt(index)[3])
                .maxLines(1)
                .textOverflow({ overflow: TextOverflow.Ellipsis })
                .margin({ top: 2 })
            }
          }
          .layoutWeight(1)
          .alignItems(HorizontalAlign.Start)
          if (row.right.length > 0) {
            Text(row.right)
              .fontSize(12)
              .fontWeight(FontWeight.Medium)
              .fontColor(this.paletteAt(index)[5])
              .margin({ left: 6 })
          }
        }
        .width('100%')
        .alignItems(VerticalAlign.Center)
      }, (row: AnnualRankRow, i: number): string => `rank_${index}_${i}`)
    }
    .width('100%')
    .margin({ top: 12 })
  }

  @Builder
  DevicesRow(page: AnnualPageModel, index: number) {
    Column() {
      Text('设备')
        .fontSize(10)
        .fontWeight(FontWeight.Bold)
        .fontColor(this.paletteAt(index)[4])
        .letterSpacing(1.5)
      Flex({ wrap: FlexWrap.Wrap }) {
        ForEach(page.devices, (d: string, i: number): void => {
          Text(d)
            .fontSize(10)
            .fontColor(this.paletteAt(index)[3])
            .backgroundColor(this.paletteAt(index)[6])
            .borderRadius(14)
            .padding({ left: 10, right: 10, top: 5, bottom: 5 })
            .margin({ right: 6, top: 8 })
        }, (d: string, i: number): string => `dev_${index}_${i}`)
      }
      .width('100%')
    }
    .width('100%')
    .alignItems(HorizontalAlign.Start)
    .margin({ top: 16 })
  }

  @Builder
  HighlightsList(page: AnnualPageModel, index: number) {
    Column({ space: 10 }) {
      ForEach(page.highlights, (h: AnnualHighlightModel, i: number): void => {
        Column() {
          Text(h.label)
            .fontSize(10)
            .fontWeight(FontWeight.Bold)
            .fontColor(this.paletteAt(index)[5])
            .letterSpacing(1.5)
          Text(h.title)
            .fontSize(17)
            .fontWeight(FontWeight.Bold)
            .fontColor(this.paletteAt(index)[2])
            .margin({ top: 4 })
            .maxLines(1)
            .textOverflow({ overflow: TextOverflow.Ellipsis })
          Text(h.description)
            .fontSize(11)
            .fontColor(this.paletteAt(index)[3])
            .margin({ top: 4 })
            .maxLines(1)
        }
        .width('100%')
        .alignItems(HorizontalAlign.Start)
        .padding(14)
        .borderRadius(14)
        .backgroundColor(this.paletteAt(index)[6])
        .border({ width: 1, color: this.paletteAt(index)[8] })
      }, (h: AnnualHighlightModel, i: number): string => `hl_${index}_${i}`)
    }
    .width('100%')
    .margin({ top: 14 })
  }

  @Builder
  NotesBlock(page: AnnualPageModel, index: number) {
    Column({ space: 10 }) {
      ForEach(page.notes, (note: string, i: number): void => {
        Row() {
          Text('•')
            .fontSize(12)
            .fontColor(this.paletteAt(index)[5])
            .margin({ right: 6 })
          Text(note)
            .fontSize(11)
            .lineHeight(17)
            .fontColor(this.paletteAt(index)[3])
            .layoutWeight(1)
        }
        .width('100%')
        .alignItems(VerticalAlign.Top)
      }, (note: string, i: number): string => `note_${index}_${i}`)
      if (page.hasCopyright) {
        Text(page.copyrightNotice)
          .fontSize(9)
          .lineHeight(14)
          .fontColor(this.paletteAt(index)[4])
          .margin({ top: 6 })
      }
    }
    .width('100%')
    .margin({ top: 16 })
    .alignItems(HorizontalAlign.Start)
  }

  @Builder
  ContentPage(page: AnnualPageModel, index: number) {
    Scroll() {
      Column() {
        Text(page.kicker)
          .fontSize(10)
          .fontWeight(FontWeight.Bold)
          .fontColor(this.paletteAt(index)[5])
          .letterSpacing(2.5)
          .width('100%')
        Text(page.title)
          .fontSize(24)
          .fontWeight(FontWeight.Bold)
          .fontColor(this.paletteAt(index)[2])
          .width('100%')
          .margin({ top: 8 })
        if (page.narrative.length > 0) {
          Text(page.narrative)
            .fontSize(13)
            .lineHeight(19)
            .fontColor(this.paletteAt(index)[3])
            .width('100%')
            .margin({ top: 6 })
        }
        if (page.hasStats) {
          this.StatsRow(page, index)
        }
        if (page.hasBars) {
          this.BarsChart(page, index)
        }
        if (page.hasHbars) {
          this.HBarsList(page, index)
        }
        if (page.hasRanks) {
          this.RankList(page, index)
        }
        if (page.hasDevices) {
          this.DevicesRow(page, index)
        }
        if (page.hasHighlights) {
          this.HighlightsList(page, index)
        }
        if (page.hasNotes) {
          this.NotesBlock(page, index)
        }
        if (page.footnote.length > 0) {
          Text(page.footnote)
            .fontSize(9)
            .lineHeight(14)
            .fontColor(this.paletteAt(index)[4])
            .width('100%')
            .margin({ top: 14 })
        }
      }
      .width('100%')
      .padding({ left: 24, right: 24, top: 82, bottom: 44 })
      .alignItems(HorizontalAlign.Start)
    }
    .width('100%')
    .height('100%')
    .backgroundColor(this.paletteAt(index)[0])
    .scrollBar(BarState.Off)
  }

  build() {
    Stack() {
      if (this.loading) {
        Column() {
          LoadingProgress()
            .width(44)
            .height(44)
            .color('#f4b860')
          Text('正在生成你的年度报告…')
            .fontSize(14)
            .fontColor('#d9c9ff')
            .margin({ top: 12 })
        }
        .width('100%')
        .height('100%')
        .justifyContent(FlexAlign.Center)
        .backgroundColor('#1b1430')
      } else if (this.errorMessage.length > 0) {
        Column() {
          Text(this.errorMessage)
            .fontSize(16)
            .fontColor('#fff7ed')
          Row({ space: 12 }) {
            Button('返回')
              .backgroundColor('#2a1e4a')
              .fontColor('#d9c9ff')
              .onClick((): void => {
                popRoute();
              })
            Button('重试')
              .backgroundColor('#f4b860')
              .fontColor('#1b1430')
              .onClick((): void => {
                void this.loadReport();
              })
          }
          .margin({ top: 20 })
        }
        .width('100%')
        .height('100%')
        .justifyContent(FlexAlign.Center)
        .backgroundColor('#1b1430')
      } else {
        Swiper() {
          ForEach(this.pages, (page: AnnualPageModel, index: number): void => {
            if (page.key === 'cover') {
              this.CoverPage(page, index)
            } else {
              this.ContentPage(page, index)
            }
          }, (page: AnnualPageModel): string => page.key)
        }
        .vertical(true)
        .indicator(false)
        .loop(false)
        .width('100%')
        .height('100%')
        .onChange((index: number): void => {
          this.currentIndex = index;
        })

        // 顶部悬浮栏：返回 + 页码（鸿蒙端不做长图导出）
        Row() {
          this.BackButton(this.currentIndex === 0 ? '#fff7ed' : this.paletteAt(this.currentIndex)[2])
          Blank()
          Text(`${this.year} · ${this.currentIndex + 1} / ${this.pages.length}`)
            .fontSize(14)
            .fontWeight(FontWeight.Bold)
            .fontColor(this.currentIndex === 0 ? '#fff7ed' : this.paletteAt(this.currentIndex)[2])
        }
        .width('100%')
        .padding({ left: 14, right: 16, top: 34, bottom: 10 })
        .backgroundColor(this.currentIndex === 0 ? '#1b1430' : this.paletteAt(this.currentIndex)[0])
        .alignItems(VerticalAlign.Center)
        .position({ x: 0, y: 0 })
      }
    }
    .width('100%')
    .height('100%')
    .backgroundColor('#1b1430')
  }
}
