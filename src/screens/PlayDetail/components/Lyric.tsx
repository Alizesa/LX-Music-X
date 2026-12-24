import { memo, useEffect, useMemo, type ComponentProps } from 'react'
import { View, FlatList, Platform, UIManager, requireNativeComponent, Text as RNText, type TextStyle, type ViewProps, type FlatListProps } from 'react-native'
import { type Line, type LyricWord, useLrcPlay, useLrcSet, useLrcWordClock } from '@/plugins/lyric'
import { createStyle } from '@/utils/tools'
import { useTheme } from '@/store/theme/hook'
import { useSettingValue } from '@/store/setting/hook'
import { setSpText } from '@/utils/pixelRatio'
import PlayLine from './PlayLine'
import { useLyricScroll } from './useLyricScroll'
import { resolveLrcColors } from './lrcColors'


type FlatListType = FlatListProps<Line>
type CellProps = ComponentProps<NonNullable<FlatListType['CellRendererComponent']>>

type FontSizeSetting = 'playDetail.horizontal.style.lrcFontSize' | 'playDetail.vertical.style.lrcFontSize'

interface SweepProps extends ViewProps {
  clock: ReturnType<typeof useLrcWordClock>
  timings: number[]
}

const SWEEP_NAME = 'LXWordLyricSweep'
// 旧版 APK 加载开发 JS 时仍能使用逐行显示。
const NativeSweep = Platform.OS === 'android' && UIManager.getViewManagerConfig(SWEEP_NAME) != null
  ? requireNativeComponent<SweepProps>(SWEEP_NAME)
  : null

const buildSweep = (words: LyricWord[]) => {
  const raw = words.map(word => word.text).join('')
  const text = raw.trim()
  const timings: number[] = []
  // JS 字符串和 Android Layout 都使用 UTF-16 偏移。保留完整字形、空格和连字，不再拆字。
  let offset = raw.trimStart().length - raw.length
  let previous = 0
  for (const word of words) {
    offset += word.text.length
    const end = Math.min(offset, text.length)
    if (end <= previous) continue
    if (!Number.isFinite(word.start) || !Number.isFinite(word.end)) return { text, timings: [] }
    timings.push(end, word.start, word.end)
    previous = end
  }
  return { text, timings }
}

const WordLine = ({ words, activeStyle, inactiveStyle, sweepStyle }: {
  words: LyricWord[]
  activeStyle: TextStyle
  inactiveStyle: TextStyle
  sweepStyle: TextStyle
}) => {
  const { text, timings } = useMemo(() => buildSweep(words), [words])
  const clock = useLrcWordClock()
  if (!NativeSweep || !timings.length) {
    return <RNText style={activeStyle} textBreakStrategy="simple">{text}</RNText>
  }
  return (
    <NativeSweep clock={clock} timings={timings}>
      <RNText style={inactiveStyle} textBreakStrategy="simple">{text}</RNText>
      <RNText
        style={sweepStyle}
        textBreakStrategy="simple" accessible={false} importantForAccessibility="no-hide-descendants"
      >{text}</RNText>
    </NativeSweep>
  )
}

interface LineProps {
  line: Line
  lineNum: number
  activeLine: number
  activeStyle: TextStyle
  inactiveStyle: TextStyle
  activeSweepStyle: TextStyle
  activeTranslationStyle: TextStyle
  inactiveTranslationStyle: TextStyle
  canWord: boolean
}
const LrcLine = memo(({
  line,
  lineNum,
  activeLine,
  activeStyle,
  inactiveStyle,
  activeSweepStyle,
  activeTranslationStyle,
  inactiveTranslationStyle,
  canWord,
}: LineProps) => {
  const isActive = activeLine == lineNum
  const showWords = isActive && !!line.words?.length && canWord

  // textBreakStrategy="simple" 用于解决某些设备上字体被截断的问题
  // https://stackoverflow.com/a/72822360
  return (
    <View style={styles.line}>
      {
        showWords && line.words
          ? <WordLine
              words={line.words}
              activeStyle={activeStyle}
              inactiveStyle={inactiveStyle}
              sweepStyle={activeSweepStyle}
            />
          : <RNText
              style={isActive ? activeStyle : inactiveStyle}
              textBreakStrategy="simple"
            >{line.text}</RNText>
      }
      {
        line.extendedLyrics.map((lrc, index) => {
          // 翻译/罗马音为空时直接跳过，避免无意义的空文本节点。
          if (!lrc) return null
          return (
            <RNText
              key={index}
              style={isActive ? activeTranslationStyle : inactiveTranslationStyle}
              textBreakStrategy="simple"
            >{lrc}</RNText>
          )
        })
      }
    </View>
  )
}, (prevProps, nextProps) => {
  return prevProps.line === nextProps.line &&
    prevProps.lineNum === nextProps.lineNum &&
    prevProps.activeStyle === nextProps.activeStyle &&
    prevProps.inactiveStyle === nextProps.inactiveStyle &&
    prevProps.activeSweepStyle === nextProps.activeSweepStyle &&
    prevProps.activeTranslationStyle === nextProps.activeTranslationStyle &&
    prevProps.inactiveTranslationStyle === nextProps.inactiveTranslationStyle &&
    prevProps.canWord === nextProps.canWord &&
    prevProps.activeLine != nextProps.lineNum &&
    nextProps.activeLine != nextProps.lineNum
})
// 首屏渲染数量固定，需覆盖最小字号下的整屏；远处的当前句由定位逻辑带入渲染窗口。
const INITIAL_LYRIC_LINES = 30
const LYRIC_WINDOW_SIZE = 5
const MAX_LYRIC_RENDER_BATCH = 8
// 一个解析结果对应一个测量表；进度变化不换表，也不把整行歌词存进布局 key。
const datasetIds = new WeakMap<Line[], number>()
let nextDataset = 0
const datasetKey = (lines: Line[]) => {
  let id = datasetIds.get(lines)
  if (id == null) datasetIds.set(lines, id = ++nextDataset)
  return id
}
const lineKey: FlatListType['keyExtractor'] = (_item, index) => String(index)

export default ({ fontSizeSetting }: { fontSizeSetting: FontSizeSetting }) => {
  const theme = useTheme()
  const wordMode = useSettingValue('playDetail.isWordByWordLyric')
  const lyricLines = useLrcSet(wordMode && NativeSweep != null)
  const { line } = useLrcPlay()
  const unsynced = lyricLines.length > 0 && lyricLines[0].time < 0
  const activeLine = unsynced ? -1 : line
  const isShowLyricProgressSetting = useSettingValue('playDetail.isShowLyricProgressSetting')
  const lrcFontSize = useSettingValue(fontSizeSetting)
  const textAlign = useSettingValue('playDetail.style.align')
  const lrcColor = useSettingValue('playDetail.style.lyricColor')
  const lrcActiveColor = useSettingValue('playDetail.style.lyricActiveColor')
  const lrcOpacity = useSettingValue('playDetail.style.lyricOpacity')
  const textShadow = useSettingValue('theme.fontShadow')
  const size = lrcFontSize / 10

  const activeColors = useMemo(() => resolveLrcColors({
    active: true,
    theme,
    lrcColor,
    lrcActiveColor,
    lrcOpacity,
  }), [theme, lrcColor, lrcActiveColor, lrcOpacity])
  const inactiveColors = useMemo(() => resolveLrcColors({
    active: false,
    theme,
    lrcColor,
    lrcActiveColor,
    lrcOpacity,
  }), [theme, lrcColor, lrcActiveColor, lrcOpacity])

  const lineStyles = useMemo(() => {
    const fontSize = setSpText(size)
    const lineHeight = fontSize * 1.3
    const shadow = textShadow
      ? {
          textShadowColor: theme['c-primary-dark-300-alpha-800'],
          textShadowOffset: { width: 0.2, height: 0.2 },
          textShadowRadius: 2,
        }
      : null
    const style = (color: string, opacity: number, textSize: number, height: number): TextStyle => ({
      ...shadow,
      ...styles.lineText,
      textAlign,
      fontSize: textSize,
      lineHeight: height,
      color,
      opacity,
    })
    const activeStyle = style(activeColors.color, activeColors.opacity, fontSize, lineHeight)
    const inactiveStyle = style(inactiveColors.color, inactiveColors.opacity, fontSize, lineHeight)
    const activeSweepStyle = { ...activeStyle, ...styles.sweepOverlay }
    const translationSize = setSpText(size * 0.8)
    const translationLineHeight = lineHeight * 0.8
    const activeTranslationStyle = {
      ...style(activeColors.translationColor, activeColors.translationOpacity, translationSize, translationLineHeight),
      ...styles.lineTranslationText,
      textAlign,
      lineHeight: translationLineHeight,
    }
    const inactiveTranslationStyle = {
      ...style(inactiveColors.translationColor, inactiveColors.translationOpacity, translationSize, translationLineHeight),
      ...styles.lineTranslationText,
      textAlign,
      lineHeight: translationLineHeight,
    }
    return { activeStyle, inactiveStyle, activeSweepStyle, activeTranslationStyle, inactiveTranslationStyle }
  }, [theme, textAlign, size, textShadow, activeColors, inactiveColors])

  const canWord = activeColors.color !== inactiveColors.color || activeColors.opacity !== inactiveColors.opacity
  // 行颜色直接切换，不再为每行创建 AnimatedColorText 动画节点；逐字模式当前行本身由原生 sweep 绘制。
  const {
    flatListRef, playLineRef, ready,
    handleScroll, handleCellLayout, handleCellUnmount, handleSpaceLayout, handleLayout, handlePlayLine,
    handleScrollBeginDrag, handleScrollEndDrag, handleMomentumScrollBegin, handleMomentumScrollEnd,
    handleScrollToIndexFailed, handleContentSizeChange,
  } = useLyricScroll(lyricLines, unsynced ? -1 : line, !unsynced && isShowLyricProgressSetting)

  const CellRendererComponent = useMemo(() => {
    const Cell = ({ index, item, cellKey, ...props }: CellProps) => {
      useEffect(() => () => { handleCellUnmount(index, item) }, [index, item])
      return <View {...props} onLayout={event => {
        // 外层 cell 的 y 是内容坐标；行内 View 的 y 只相对当前 cell。
        props.onLayout?.(event)
        handleCellLayout(index, item, event.nativeEvent.layout)
      }} />
    }
    return Cell
  }, [handleCellLayout, handleCellUnmount])

  const renderItem: FlatListType['renderItem'] = ({ item, index }) => {
    return (
      <LrcLine
        line={item}
        lineNum={index}
        activeLine={activeLine}
        activeStyle={lineStyles.activeStyle}
        inactiveStyle={lineStyles.inactiveStyle}
        activeSweepStyle={lineStyles.activeSweepStyle}
        activeTranslationStyle={lineStyles.activeTranslationStyle}
        inactiveTranslationStyle={lineStyles.inactiveTranslationStyle}
        canWord={canWord}
      />
    )
  }

  const spaceComponent = useMemo(() => (
    <View style={styles.space} onLayout={handleSpaceLayout}></View>
  ), [handleSpaceLayout])

  return (
    <>
      <FlatList
        key={datasetKey(lyricLines)}
        data={lyricLines}
        renderItem={renderItem}
        CellRendererComponent={CellRendererComponent}
        keyExtractor={lineKey}
        style={[styles.container, { opacity: ready ? 1 : 0 }]}
        ref={flatListRef}
        showsVerticalScrollIndicator={false}
        ListHeaderComponent={unsynced ? null : spaceComponent}
        ListFooterComponent={unsynced ? null : spaceComponent}
        onScrollBeginDrag={handleScrollBeginDrag}
        onScrollEndDrag={handleScrollEndDrag}
        onMomentumScrollBegin={handleMomentumScrollBegin}
        onMomentumScrollEnd={handleMomentumScrollEnd}
        onLayout={handleLayout}
        onContentSizeChange={handleContentSizeChange}
        fadingEdgeLength={100}
        initialNumToRender={INITIAL_LYRIC_LINES}
        windowSize={LYRIC_WINDOW_SIZE}
        maxToRenderPerBatch={MAX_LYRIC_RENDER_BATCH}
        onScrollToIndexFailed={handleScrollToIndexFailed}
        onScroll={handleScroll}
      />
      { isShowLyricProgressSetting && !unsynced ? <PlayLine ref={playLineRef} onPlayLine={handlePlayLine} /> : null }
    </>
  )
}

const styles = createStyle({
  container: {
    flex: 1,
    paddingLeft: 20,
    paddingRight: 20,
  },
  space: {
    paddingTop: '100%',
  },
  line: {
    paddingTop: 10,
    paddingBottom: 10,
  },
  lineText: {
    textAlign: 'center',
  },
  sweepOverlay: {
    position: 'absolute',
    left: 0,
    right: 0,
    top: 0,
    bottom: 0,
  },
  lineTranslationText: {
    textAlign: 'center',

    paddingTop: 5,
  },
})
