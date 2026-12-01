import { memo, useMemo } from 'react'
import { StyleSheet, View } from 'react-native'

import Section from '../components/Section'
import SubTitle from '../components/SubTitle'
import CheckBox from '@/components/common/CheckBox'
import { useSettingValue } from '@/store/setting/hook'
import { updateSetting } from '@/core/common'
import { useI18n } from '@/lang'

type UrlSource = LX.AppSetting['download.urlSource']

const urlSourceList: UrlSource[] = ['source', 'account']

const UrlSourceItem = ({ id }: { id: UrlSource }) => {
  const t = useI18n()
  const current = useSettingValue('download.urlSource')
  const isActive = useMemo(() => current == id, [current, id])
  return <CheckBox
    marginRight={8}
    check={isActive}
    label={t(id == 'source' ? 'url_source_script' : 'url_source_account')}
    onChange={() => { updateSetting({ 'download.urlSource': id }) }}
    need
  />
}

export default memo(() => {
  const t = useI18n()

  return (
    <Section title={t('setting_download')}>
      <SubTitle title={t('download_url_source')}>
        <View style={styles.list}>
          {urlSourceList.map(id => <UrlSourceItem id={id} key={id} />)}
        </View>
      </SubTitle>
    </Section>
  )
})

const styles = StyleSheet.create({
  list: {
    flexDirection: 'row',
    flexWrap: 'wrap',
  },
})
