import { redirect } from 'next/navigation'

/** Applications belong to services now (migration 111): Settings > Services. */
export default function ApplicationsSettingsMoved() {
  redirect('/portal/settings/services')
}
