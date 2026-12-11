type ColGroupProps = {
  showMembers: boolean
}

/** 마지막 열(확인/관리) 너비 동일 — 두 표 세로 정렬 일치 */
export function BulkInputTableColGroup({ showMembers }: ColGroupProps) {
  if (showMembers) {
    return (
      <colgroup>
        <col style={{ width: '7%' }} />
        <col style={{ width: '9%' }} />
        <col style={{ width: '13%' }} />
        <col style={{ width: '12%' }} />
        <col style={{ width: '20%' }} />
        <col style={{ width: '11%' }} />
        <col style={{ width: '12%' }} />
        <col style={{ width: '10%' }} />
        <col style={{ width: '8%' }} />
      </colgroup>
    )
  }
  return (
    <colgroup>
      <col style={{ width: '7%' }} />
      <col style={{ width: '9%' }} />
      <col style={{ width: '14%' }} />
      <col style={{ width: '12%' }} />
      <col style={{ width: '24%' }} />
      <col style={{ width: '12%' }} />
      <col style={{ width: '13%' }} />
      <col style={{ width: '8%' }} />
    </colgroup>
  )
}
