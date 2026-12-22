import { memo, useEffect, useMemo, type ComponentProps } from 'react'
import { View, FlatList, Text as RNText, type FlatListProps } from 'react-native'
import { type Line, type LyricWord, useLrcPlay, useLrcSet, useLrcWordClock } from '@/plugins/lyric'
import { createStyle } from '@/utils/tools'
import { useTheme } from '@/store/theme/hook'
import { useSettingValue } from '@/store/setting/hook'
import Text, { AnimatedColorText } from '@/components/common/Text'
import { setSpText } from '@/utils/pixelRatio'
import PlayLine from './PlayLine'
import { useLyricScroll } from './useLyricScroll'
import { resolveLrcColors, type LrcColors } from './lrcColors'


type FlatListType = FlatListProps<Line>
type CellProps = ComponentProps<NonNullable<FlatListType['CellRendererComponent']>>

type FontSizeSetting = 'playDetail.horizontal.style.lrcFontSize' | 'playDetail.vertical.style.lrcFontSize'

const parseColor = (color: string): [number, number, number, number] | null => {
  const value = color.trim()
  let match = /^rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)(?:\s*,\s*([\d.]+))?\s*\)$/i.exec(value)
  if (match) return [Number(match[1]), Number(match[2]), Number(match[3]), match[4] == null ? 1 : Number(match[4])]
  match = /^#([\da-f]{3,8})$/i.exec(value)
  if (!match) return null
  const hex = match[1]
  if (hex.length === 3 || hex.length === 4) {
    return [
      parseInt(hex[0] + hex[0], 16),
      parseInt(hex[1] + hex[1], 16),
      parseInt(hex[2] + hex[2], 16),
      hex.length === 4 ? parseInt(hex[3] + hex[3], 16) / 255 : 1,
    ]
  }
  if (hex.length === 6 || hex.length === 8) {
    return [
      parseInt(hex.slice(0, 2), 16),
      parseInt(hex.slice(2, 4), 16),
      parseInt(hex.slice(4, 6), 16),
      hex.length === 8 ? parseInt(hex.slice(6, 8), 16) / 255 : 1,
    ]
  }
  return null
}

const mixColor = (from: string, to: string, progress: number) => {
  const start = parseColor(from)
  const end = parseColor(to)
  if (!start || !end) return progress >= 0.5 ? to : from
  const channel = (index: number) => Math.round(start[index] + (end[index] - start[index]) * progress)
  return `rgba(${channel(0)}, ${channel(1)}, ${channel(2)}, ${(start[3] + (end[3] - start[3]) * progress).toFixed(3)})`
}

// 未播放与当前行颜色相同（或几乎相同）时颜色插值看不出来，参考 Motify 用下划线标记已唱进度。
const needsWordUnderline = (from: string, to: string) => {
  if (from.trim() === to.trim()) return true
  const start = parseColor(from)
  const end = parseColor(to)
  if (!start || !end) return false
  return Math.max(
    Math.abs(start[0] - end[0]),
    Math.abs(start[1] - end[1]),
    Math.abs(start[2] - end[2]),
    Math.abs(start[3] - end[3]) * 255,
  ) < 24
}

const WordLine = ({ words, activeColors, inactiveColors, size, textAlign, lineHeight }: {
  words: LyricWord[]
  activeColors: LrcColors
  inactiveColors: LrcColors
  size: number
  textAlign: 'center' | 'left' | 'right'
  lineHeight: number
}) => {
  const time = useLrcWordClock()
  const useUnderline = needsWordUnderline(inactiveColors.color, activeColors.color)
  return (
    <Text style={{
      ...styles.lineText,
      textAlign,
      lineHeight,
    }} textBreakStrategy="simple" color={inactiveColors.color} size={size}>
      {
        words.map((word, index) => {
          const duration = word.end - word.start
          const progress = duration > 0
            ? Math.min(1, Math.max(0, (time - word.start) / duration))
            : time >= word.start ? 1 : 0
          const color = progress >= 1
            ? activeColors.color
            : progress <= 0 ? inactiveColors.color : mixColor(inactiveColors.color, activeColors.color, progress)
          return (
            <RNText
              key={index}
              style={useUnderline && progress > 0
                ? { color, textDecorationLine: 'underline', textDecorationColor: color }
                : { color }}
            >{word.text}</RNText>
          )
        })
      }
    </Text>
  )
}

interface LineProps {
  fontSizeSetting: FontSizeSetting
  line: Line
  lineNum: number
  activeLine: number
}
const LrcLine = memo(({ line, lineNum, activeLine, fontSizeSetting }: LineProps) => {
  const theme = useTheme()
  const lrcFontSize = useSettingValue(fontSizeSetting)
  const textAlign = useSettingValue('playDetail.style.align')
  const lrcColor = useSettingValue('playDetail.style.lyricColor')
  const lrcActiveColor = useSettingValue('playDetail.style.lyricActiveColor')
  const lrcOpacity = useSettingValue('playDetail.style.lyricOpacity')
  const wordMode = useSettingValue('playDetail.isWordByWordLyric')
  const size = lrcFontSize / 10
  const lineHeight = setSpText(size) * 1.3
  const isActive = activeLine == lineNum

  const colors = useMemo(() => resolveLrcColors({
    active: isActive,
    theme,
    lrcColor,
    lrcActiveColor,
    lrcOpacity,
  }), [isActive, theme, lrcColor, lrcActiveColor, lrcOpacity])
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
  const showWords = wordMode && isActive && !!line.words?.length

  // textBreakStrategy="simple" 用于解决某些设备上字体被截断的问题
  // https://stackoverflow.com/a/72822360
  return (
    <View style={styles.line}>
      {
        showWords && line.words
          ? <WordLine
              words={line.words}
              activeColors={activeColors}
              inactiveColors={inactiveColors}
              size={size}
              textAlign={textAlign}
              lineHeight={lineHeight}
            />
          : <AnimatedColorText
              style={{
                ...styles.lineText,
                textAlign,
                lineHeight,
              }}
              textBreakStrategy="simple"
              color={colors.color}
              opacity={colors.opacity}
              size={size}
            >{line.text}</AnimatedColorText>
      }
      {
        line.extendedLyrics.map((lrc, index) => {
          return (<AnimatedColorText style={{
            ...styles.lineTranslationText,
            textAlign,
            lineHeight: lineHeight * 0.8,
          }} textBreakStrategy="simple" key={index} color={colors.translationColor} opacity={colors.translationOpacity} size={size * 0.8}>{lrc}</AnimatedColorText>)
        })
      }
    </View>
  )
}, (prevProps, nextProps) => {
  return prevProps.fontSizeSetting === nextProps.fontSizeSetting && prevProps.line === nextProps.line &&
    prevProps.activeLine != nextProps.lineNum &&
    nextProps.activeLine != nextProps.lineNum
})
// 首屏渲染数量固定，远处的当前句由定位逻辑带入渲染窗口。
const INITIAL_LYRIC_LINES = 30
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
  const lyricLines = useLrcSet()
  const { line } = useLrcPlay()
  const unsynced = lyricLines.length > 0 && lyricLines[0].time < 0
  const activeLine = unsynced ? -1 : line
  const isShowLyricProgressSetting = useSettingValue('playDetail.isShowLyricProgressSetting')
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
      <LrcLine fontSizeSetting={fontSizeSetting} line={item} lineNum={index} activeLine={activeLine} />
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
  lineTranslationText: {
    textAlign: 'center',

    paddingTop: 5,
  },
})
