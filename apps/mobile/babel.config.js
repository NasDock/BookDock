/**
 * Babel 配置
 *
 * Release 构建（BABEL_ENV=production / NODE_ENV=production）时移除所有 console.* 调用，
 * 减小 JS bundle 体积、避免调试日志泄漏。Debug 开发时保留，方便排查。
 */
const isProduction =
  process.env.BABEL_ENV === 'production' || process.env.NODE_ENV === 'production';

/**
 * 内联 Babel 插件：release 时移除调试级 console 调用（log/debug/info），
 * 保留 error/warn 以便线上错误排查。
 * 不引入额外依赖，避免改动 lockfile。
 */
const REMOVED_METHODS = new Set(['log', 'debug', 'info']);
const removeConsolePlugin = () => ({
  visitor: {
    CallExpression(path) {
      const callee = path.node.callee;
      if (
        callee &&
        callee.type === 'MemberExpression' &&
        callee.object &&
        callee.object.type === 'Identifier' &&
        callee.object.name === 'console' &&
        callee.property &&
        callee.property.type === 'Identifier' &&
        REMOVED_METHODS.has(callee.property.name) &&
        path.parentPath.isExpressionStatement()
      ) {
        path.parentPath.remove();
      }
    },
  },
});

module.exports = function (api) {
  api.cache(true);
  const plugins = [
    [
      'module-resolver',
      {
        alias: {
          '@': './src',
        },
      },
    ],
  ];

  if (isProduction) {
    plugins.push(removeConsolePlugin);
  }

  return {
    presets: ['babel-preset-expo'],
    plugins,
  };
};
