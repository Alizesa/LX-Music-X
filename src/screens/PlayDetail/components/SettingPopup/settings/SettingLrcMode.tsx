import { View } from 'react-native'
import Text from '@/components/common/Text'
import CheckBox from '@/components/common/CheckBox'
import { useSettingValue } from '@/store/setting/hook'
import { updateSetting } from '@/core/common'
import { useI18n } from '@/lang'
import styles from './style'

export default () => {
  const t = useI18n()
  const isWordByWord = useSettingValue('playDetail.isWordByWordLyric')

  const setWordByWord = (value: boolean) => {
    if (isWordByWord === value) return
    updateSetting({ 'playDetail.isWordByWordLyric': value })
  }

  return (
    <View style={styles.container}>
      <Text>{t('play_detail_setting_lrc_mode')}</Text>
      <View style={styles.content}>
        <View style={styles.list}>
          <CheckBox
            marginBottom={3}
            check={isWordByWord}
            label={t('play_detail_setting_lrc_mode_word')}
            onChange={() => { setWordByWord(true) }}
            need
          />
          <CheckBox
            marginBottom={3}
            check={!isWordByWord}
            label={t('play_detail_setting_lrc_mode_line')}
            onChange={() => { setWordByWord(false) }}
            need
          />
        </View>
      </View>
    </View>
  )
}
