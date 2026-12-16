import React from 'react';
import { Linking, StyleSheet, Text, View, TextStyle } from 'react-native';

interface MarkdownTextProps {
  text: string;
  color: string;
  secondaryColor?: string;
}

type InlineToken =
  | { type: 'text'; value: string }
  | { type: 'bold'; value: string }
  | { type: 'italic'; value: string }
  | { type: 'code'; value: string }
  | { type: 'link'; value: string; url: string };

/** 解析行内语法：**粗体**、*斜体*、`行内代码`、[链接](url) */
const parseInline = (text: string): InlineToken[] => {
  const tokens: InlineToken[] = [];
  const pattern = /(\*\*[^*]+\*\*|__[^_]+__|\*[^*\n]+\*|_[^_\n]+_|`[^`]+`|\[[^\]]+\]\([^)]+\))/g;
  let lastIndex = 0;
  let match: RegExpExecArray | null;

  while ((match = pattern.exec(text)) !== null) {
    if (match.index > lastIndex) {
      tokens.push({ type: 'text', value: text.slice(lastIndex, match.index) });
    }
    const part = match[0];
    if (part.startsWith('**') || part.startsWith('__')) {
      tokens.push({ type: 'bold', value: part.slice(2, -2) });
    } else if (part.startsWith('`')) {
      tokens.push({ type: 'code', value: part.slice(1, -1) });
    } else if (part.startsWith('[')) {
      const linkMatch = /^\[([^\]]+)\]\(([^)]+)\)$/.exec(part);
      if (linkMatch) {
        tokens.push({ type: 'link', value: linkMatch[1], url: linkMatch[2] });
      } else {
        tokens.push({ type: 'text', value: part });
      }
    } else {
      tokens.push({ type: 'italic', value: part.slice(1, -1) });
    }
    lastIndex = match.index + part.length;
  }

  if (lastIndex < text.length) {
    tokens.push({ type: 'text', value: text.slice(lastIndex) });
  }
  return tokens;
};

/**
 * 轻量 Markdown 渲染：支持 release 说明常用的
 * 标题、无序/有序列表、引用、分隔线、行内粗体/斜体/代码/链接。
 */
export const MarkdownText = ({ text, color, secondaryColor }: MarkdownTextProps) => {
  const muted = secondaryColor || color;
  const lines = text.replace(/\r\n/g, '\n').split('\n');

  const renderInline = (value: string, baseStyle: TextStyle) => {
    const tokens = parseInline(value);
    return tokens.map((token, index) => {
      switch (token.type) {
        case 'bold':
          return (
            <Text key={index} style={[baseStyle, styles.bold]}>
              {token.value}
            </Text>
          );
        case 'italic':
          return (
            <Text key={index} style={[baseStyle, styles.italic]}>
              {token.value}
            </Text>
          );
        case 'code':
          return (
            <Text
              key={index}
              style={[baseStyle, styles.inlineCode, { color }]}
            >
              {token.value}
            </Text>
          );
        case 'link':
          return (
            <Text
              key={index}
              style={[baseStyle, styles.link]}
              onPress={() => {
                Linking.openURL(token.url).catch(() => {});
              }}
            >
              {token.value}
            </Text>
          );
        default:
          return (
            <Text key={index} style={baseStyle}>
              {token.value}
            </Text>
          );
      }
    });
  };

  const blocks: React.ReactNode[] = [];
  let inCodeBlock = false;
  const codeLines: string[] = [];

  const flushCodeBlock = (key: string) => {
    if (codeLines.length === 0) return;
    blocks.push(
      <View key={key} style={[styles.codeBlock, { backgroundColor: 'rgba(127,127,127,0.12)' }]}>
        <Text style={[styles.codeBlockText, { color }]}>{codeLines.join('\n')}</Text>
      </View>,
    );
    codeLines.length = 0;
  };

  lines.forEach((rawLine, index) => {
    const line = rawLine.replace(/\s+$/, '');

    // 代码块围栏
    if (/^\s*```/.test(line)) {
      if (inCodeBlock) {
        flushCodeBlock(`code-${index}`);
        inCodeBlock = false;
      } else {
        inCodeBlock = true;
      }
      return;
    }
    if (inCodeBlock) {
      codeLines.push(rawLine);
      return;
    }

    if (!line.trim()) {
      blocks.push(<View key={`space-${index}`} style={styles.spacer} />);
      return;
    }

    // 分隔线
    if (/^\s*(-{3,}|\*{3,}|_{3,})\s*$/.test(line)) {
      blocks.push(
        <View key={`hr-${index}`} style={[styles.hr, { backgroundColor: 'rgba(127,127,127,0.25)' }]} />,
      );
      return;
    }

    // 标题
    const headingMatch = /^(#{1,6})\s+(.*)$/.exec(line);
    if (headingMatch) {
      const level = headingMatch[1].length;
      const headingStyle = StyleSheet.flatten([
        styles.heading,
        level <= 1 ? styles.heading1 : level === 2 ? styles.heading2 : styles.heading3,
        { color },
      ]);
      blocks.push(
        <Text key={`h-${index}`} style={headingStyle}>
          {renderInline(headingMatch[2], headingStyle)}
        </Text>,
      );
      return;
    }

    // 引用
    const quoteMatch = /^\s*>\s?(.*)$/.exec(line);
    if (quoteMatch) {
      blocks.push(
        <View
          key={`q-${index}`}
          style={[styles.quote, { borderLeftColor: 'rgba(127,127,127,0.4)' }]}
        >
          <Text style={{ color: muted, fontSize: 13, lineHeight: 20 }}>
            {renderInline(quoteMatch[1], { color: muted, fontSize: 13, lineHeight: 20 })}
          </Text>
        </View>,
      );
      return;
    }

    // 无序列表
    const bulletMatch = /^(\s*)[-*+]\s+(.*)$/.exec(line);
    if (bulletMatch) {
      const depth = Math.min(Math.floor(bulletMatch[1].length / 2), 3);
      blocks.push(
        <View
          key={`ul-${index}`}
          style={[styles.listItem, { paddingLeft: depth * 14 }]}
        >
          <Text style={[styles.bullet, { color: muted }]}>
            {depth === 0 ? '•' : depth === 1 ? '◦' : '▪'}
          </Text>
          <Text style={[styles.bodyText, { color, flex: 1 }]}>
            {renderInline(bulletMatch[2], { color, fontSize: 14, lineHeight: 20 })}
          </Text>
        </View>,
      );
      return;
    }

    // 有序列表
    const orderedMatch = /^(\s*)(\d+)[.)]\s+(.*)$/.exec(line);
    if (orderedMatch) {
      const depth = Math.min(Math.floor(orderedMatch[1].length / 2), 3);
      blocks.push(
        <View
          key={`ol-${index}`}
          style={[styles.listItem, { paddingLeft: depth * 14 }]}
        >
          <Text style={[styles.bullet, { color: muted }]}>
            {`${orderedMatch[2]}.`}
          </Text>
          <Text style={[styles.bodyText, { color, flex: 1 }]}>
            {renderInline(orderedMatch[3], { color, fontSize: 14, lineHeight: 20 })}
          </Text>
        </View>,
      );
      return;
    }

    // 普通段落
    blocks.push(
      <Text key={`p-${index}`} style={[styles.bodyText, { color }]}>
        {renderInline(line, { color, fontSize: 14, lineHeight: 20 })}
      </Text>,
    );
  });

  if (inCodeBlock) flushCodeBlock('code-end');

  return <View>{blocks}</View>;
};

const styles = StyleSheet.create({
  heading: {
    fontWeight: '700',
  },
  heading1: {
    fontSize: 17,
    lineHeight: 24,
    marginBottom: 6,
  },
  heading2: {
    fontSize: 16,
    lineHeight: 22,
    marginBottom: 5,
  },
  heading3: {
    fontSize: 15,
    lineHeight: 21,
    marginBottom: 4,
  },
  bodyText: {
    fontSize: 14,
    lineHeight: 20,
  },
  listItem: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    marginBottom: 3,
  },
  bullet: {
    width: 16,
    fontSize: 14,
    lineHeight: 20,
  },
  bold: {
    fontWeight: '700',
  },
  italic: {
    fontStyle: 'italic',
  },
  inlineCode: {
    fontFamily: 'monospace',
    fontSize: 13,
    backgroundColor: 'rgba(127,127,127,0.12)',
  },
  link: {
    color: '#2563EB',
    textDecorationLine: 'underline',
  },
  quote: {
    borderLeftWidth: 3,
    paddingLeft: 10,
    marginBottom: 4,
  },
  hr: {
    height: StyleSheet.hairlineWidth,
    marginVertical: 8,
  },
  spacer: {
    height: 6,
  },
  codeBlock: {
    borderRadius: 6,
    padding: 10,
    marginBottom: 6,
  },
  codeBlockText: {
    fontFamily: 'monospace',
    fontSize: 12,
    lineHeight: 18,
  },
});
