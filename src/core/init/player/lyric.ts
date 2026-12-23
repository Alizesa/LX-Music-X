import { init as initLyricPlayer, toggleTranslation, toggleRoma, play, pause, stop, seekWhilePaused, setLyric, setPlaybackRate } from '@/core/lyric'
import { updateSetting } from '@/core/common'
import {
  onDesktopLyricPositionChange,
  onDesktopLyricLongPress,
  showDesktopLyric,
  onLyricLinePlay,
  showRemoteLyric,
  toggleDesktopLyricLock,
} from '@/core/desktopLyric'
import { toast } from '@/utils/tools'
import settingState from '@/store/setting/state'
import playerState from '@/store/player/state'
import { updateNowPlayingTitles } from '@/plugins/player/utils'
import { setLastLyric } from '@/core/player/playInfo'

const updateRemoteLyric = async(lrc?: string) => {
  setLastLyric(lrc)
  if (lrc == null) {
    void updateNowPlayingTitles({
      title: playerState.musicInfo.name,
      artist: playerState.musicInfo.singer ?? '',
      album: playerState.musicInfo.album ?? '',
    })
  } else {
    void updateNowPlayingTitles({
      title: lrc,
      artist: `${playerState.musicInfo.name}${playerState.musicInfo.singer ? ` - ${playerState.musicInfo.singer}` : ''}`,
      album: playerState.musicInfo.album ?? '',
    })
  }
}

export default async(setting: LX.AppSetting) => {
  await initLyricPlayer()
  await Promise.all([
    setPlaybackRate(setting['player.playbackRate']),
    toggleTranslation(setting['player.isShowLyricTranslation']),
    toggleRoma(setting['player.isShowLyricRoma']),
  ])

  if (setting['desktopLyric.enable']) {
    showDesktopLyric().catch(() => {
      updateSetting({ 'desktopLyric.enable': false })
    })
  }
  if (setting['player.isShowBluetoothLyric']) {
    showRemoteLyric(true).catch(() => {
      updateSetting({ 'player.isShowBluetoothLyric': false })
    })
  }
  onDesktopLyricPositionChange(position => {
    updateSetting({
      'desktopLyric.position.x': position.x,
      'desktopLyric.position.y': position.y,
    })
  })
  // 桌面歌词窗口内长按 = 锁定位置（锁定后窗口收不到触摸，解锁得回 App 里来：
  // 设置页的锁定开关，或播放页长按歌词按钮）
  onDesktopLyricLongPress(() => {
    if (settingState.setting['desktopLyric.isLock']) return
    void toggleDesktopLyricLock(true).then(() => {
      updateSetting({ 'desktopLyric.isLock': true })
      toast(global.i18n.t('setting_lyric_desktop_lock_tip'), 'long')
    })
  })
  onLyricLinePlay(({ text, extendedLyrics }) => {
    if (!text && !playerState.isPlay) {
      void updateRemoteLyric()
    } else {
      void updateRemoteLyric(text)
    }
  })


  global.app_event.on('play', play)
  global.app_event.on('pause', pause)
  global.app_event.on('setProgress', seekWhilePaused)
  global.app_event.on('stop', stop)
  global.app_event.on('error', pause)
  global.app_event.on('musicToggled', stop)
  global.app_event.on('lyricUpdated', setLyric)
}
