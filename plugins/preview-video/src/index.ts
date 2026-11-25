import type { Plugin } from '@lite-ide/kernel'
import { isVideoExtension } from '@lite-ide/workbench'
// Bundle-format build: the preview component is statically imported so the
// CJS dist stays a single file (no rollup dynamic-import chunks).
import VideoPreview from './VideoPreview'
import './plugin.css'

export const previewVideoPlugin: Plugin = {
  id: 'builtin.preview-video',
  name: 'Video Previewer',
  activate(ctx) {
    ctx.contribute('i18n', {
      locale: 'zh-CN',
      messages: {
        'previewVideo.label': '视频',
        'previewVideo.regionLabel': '视频预览：{name}',
        'previewVideo.loadError': '无法播放视频文件：{path}（{mime}）',
        'previewVideo.toggleLoop': '切换循环',
        'previewVideo.loopTitle': '循环播放',
        'previewVideo.playbackSpeed': '播放倍速',
        'previewVideo.frameControls': '逐帧',
        'previewVideo.stepBack': '上一帧',
        'previewVideo.stepBackShortcut': '上一帧 (,)',
        'previewVideo.stepForward': '下一帧',
        'previewVideo.stepForwardShortcut': '下一帧 (.)',
        'previewVideo.frameCounter': '帧 {index}',
        'previewVideo.firstFrame': '已是第一帧',
        'previewVideo.lastFrame': '已是最后一帧',
      },
    })
    ctx.contribute('i18n', {
      locale: 'en-US',
      messages: {
        'previewVideo.label': 'Video',
        'previewVideo.regionLabel': 'Video preview: {name}',
        'previewVideo.loadError': 'Unable to play video file: {path} ({mime})',
        'previewVideo.toggleLoop': 'Toggle loop',
        'previewVideo.loopTitle': 'Loop playback',
        'previewVideo.playbackSpeed': 'Playback speed',
        'previewVideo.frameControls': 'Frame stepping',
        'previewVideo.stepBack': 'Previous frame',
        'previewVideo.stepBackShortcut': 'Previous frame (,)',
        'previewVideo.stepForward': 'Next frame',
        'previewVideo.stepForwardShortcut': 'Next frame (.)',
        'previewVideo.frameCounter': 'Frame {index}',
        'previewVideo.firstFrame': 'Already at the first frame',
        'previewVideo.lastFrame': 'Already at the last frame',
      },
    })

    ctx.contribute('previewer.provider', {
      id: 'preview-video',
      label: 'Video',
      labelKey: 'previewVideo.label',
      priority: 60,
      canHandle: (file) => isVideoExtension(file.ext),
      load: () => Promise.resolve({ default: VideoPreview }),
    })
  },
}

export default previewVideoPlugin
