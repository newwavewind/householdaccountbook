import { describe, expect, it } from 'vitest'
import { parsePollData, serializePollData } from './communityPollTypes'

const good = {
  pollId: 'p1',
  question: '점심 메뉴?',
  options: [
    { id: 'a', label: '국밥' },
    { id: 'b', label: '김밥' },
  ],
}

describe('parsePollData', () => {
  it('정상 투표는 그대로 읽는다', () => {
    const p = parsePollData(JSON.stringify(good))
    expect(p?.question).toBe('점심 메뉴?')
    expect(p?.options).toEqual(good.options)
    expect(p?.settings.allowRevote).toBe(true)
  })

  it('항목 이름이 글자가 아니면 그 항목을 뺀다(화면 멈춤 방지)', () => {
    const p = parsePollData(
      JSON.stringify({
        ...good,
        options: [...good.options, { id: 'c', label: { evil: 1 } }, { id: 7, label: 'x' }],
      }),
    )
    expect(p?.options.map((o) => o.id)).toEqual(['a', 'b'])
  })

  it('질문이 글자가 아니거나 항목이 2개 미만이면 null', () => {
    expect(parsePollData(JSON.stringify({ ...good, question: { a: 1 } }))).toBeNull()
    expect(
      parsePollData(JSON.stringify({ ...good, options: [good.options[0], { id: 'x', label: '' }] })),
    ).toBeNull()
    expect(parsePollData(JSON.stringify({ ...good, options: 'ab' }))).toBeNull()
    expect(parsePollData('null')).toBeNull()
    expect(parsePollData('{')).toBeNull()
  })

  it('같은 id 가 두 번 나오면 하나만 쓴다', () => {
    const p = parsePollData(
      JSON.stringify({ ...good, options: [...good.options, { id: 'a', label: '중복' }] }),
    )
    expect(p?.options).toHaveLength(2)
  })

  it('저장 → 읽기 왕복', () => {
    const p = parsePollData(JSON.stringify(good))!
    expect(parsePollData(serializePollData(p))).toEqual(p)
  })
})
