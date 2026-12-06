const base = require('./electron-builder.config.cjs')

/**
 * 只给本机试用的打包配置：产物改到 dist-local，并保留全部 locale。
 *
 * 为什么要这个文件：主配置里 `electronLanguages: ['zh-CN','en-US']` 会让
 * electron-builder 把其余 50+ 个 locale 挨个删掉，正好撞上构建沙箱的
 * 「单次批量删除 50 个文件需确认」保护，本地打包直接失败。
 * 试用包多带几 MB 语言包无所谓，正式发布仍走 CI 用主配置。
 *
 * @type {import('electron-builder').Configuration}
 */
const config = {
  ...base,
  directories: { ...base.directories, output: 'dist-local' }
}

delete config.electronLanguages

module.exports = config
