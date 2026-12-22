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

const rgbaColor = (color: [number, number, number, number], opacity: number) =>
  `rgba(${color[0]}, ${color[1]}, ${color[2]}, ${(color[3] * opacity).toFixed(3)})`

const buildWordCells = (words: LyricWord[]) => {
  const cells: Array<{ text: string, start: number, end: number }> = []
  for (const word of words) {
    const chars = Array.from(word.text)
    if (!chars.length) continue
    const duration = Math.max(0, word.end - word.start)
    if (chars.length === 1 || duration === 0) {
      cells.push({ text: word.text, start: word.start, end: word.end })
      continue
    }
    for (let index = 0; index < chars.length; index++) {
      cells.push({
        text: chars[index],
        start: word.start + duration * index / chars.length,
        end: word.start + duration * (index + 1) / chars.length,
      })
    }
  }
  return cells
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
  const cells = useMemo(() => buildWordCells(words), [words])
  const fromColor = parseColor(inactiveColors.color)
  const toColor = parseColor(activeColors.color)
  const inactiveStyle = fromColor
    ? { color: rgbaColor(fromColor, inactiveColors.opacity) }
    : { color: inactiveColors.color, opacity: inactiveColors.opacity }
  const activeStyle = toColor
    ? { color: rgbaColor(toColor, activeColors.opacity) }
    : { color: activeColors.color, opacity: activeColors.opacity }
  return (
    <Text style={{
      ...styles.lineText,
      textAlign,
      lineHeight,
    }} textBreakStrategy="simple" color={inactiveColors.color} size={size}>
      {
        cells.map((cell, index) => {
          const sung = time >= (cell.start + cell.end) / 2
          return <RNText key={index} style={sung ? activeStyle : inactiveStyle}>{cell.text}</RNText>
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
