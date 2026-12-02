import { writeFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { average, horizons } from '../data/forecast'
import { TOOL_LAYERS } from '../next/layers'
import { LINES, lineText } from '../next/roadLines'
import { Ledger, runTool, type BotData } from './facts'
import { ASSET_CLASSES, GUIDE, LAYERS, PAGES, TOOLS } from './spec'
import { HAS_DATA, loadRoad } from './testctx'

describe('the assistant\'s list of checks', () => {
  it('is the app\'s own list, key for key and label for label', () => {
    const app = Object.fromEntries(Object.entries(TOOL_LAYERS).map(([tool, ls]) => [tool, Object.fromEntries((ls ?? []).map(l => [l.key, l.label]))]))
    expect(LAYERS).toEqual(app)
  })
})

describe.runIf(HAS_DATA)('the assistant\'s tools on Beaverton Rd', () => {
  const road = loadRoad('beaverton-rd')
  const data: BotData = { roadId: 'beaverton-rd', ctx: road.ctx, forecast: road.forecast, survey: road.survey, county: 'Boone County', roads: [{ id: 'beaverton-rd', name: road.ctx.road.name }] }
  const led = new Ledger('beaverton-rd')
  const run = (tool: string, input: unknown = {}) => runTool(tool, input, data, led)

  it('runs every tool and every check without an error', () => {
    const out: string[] = []
    const calls: [string, unknown][] = [
      ['road_overview', {}], ['findings', {}], ['pavement_by_tenth_mile', {}], ['forecast', { year: '' }], ['forecast', { year: '2036' }], ['forecast', { year: 'survey' }],
      ['costs', { dollars: 'inflated' }], ['costs', { dollars: 'plain' }], ['costs', { dollars: 'npv' }], ['forecast_basis', {}], ['at_station', { station: '61+40' }],
      ...Object.values(LAYERS).flatMap(t => Object.keys(t)).map((layer): [string, unknown] => ['layer', { layer, from_station: '', to_station: '' }]),
      ['layer', { layer: 'signs', from_station: '40+00', to_station: '60+00' }],
      ...ASSET_CLASSES.map((c): [string, unknown] => ['assets', { class: c, from_station: '', to_station: '' }]),
      ...PAGES.map((page): [string, unknown] => ['open_page', { page, layer: '', station: '' }]),
      ['open_page', { page: 'explore', layer: 'sight', station: '47+50' }],
    ]
    for (const [tool, input] of calls) {
      const r = run(tool, input)
      out.push(`\n=== ${tool} ${JSON.stringify(input)}\n${r.text}`)
      expect(r.is_error, `${tool} ${JSON.stringify(input)}: ${r.text}`).toBeFalsy()
      expect(r.facts.length).toBeGreaterThan(0)
    }
    if (process.env.BOT_DUMP) writeFileSync(process.env.BOT_DUMP, out.join('\n'))
  })

  it('gives facts that stand alone and links that the router knows', () => {
    for (const f of led.facts) {
      expect(f.text).not.toMatch(/undefined|NaN|null|\[object/)
      expect(f.text.length).toBeGreaterThan(12)
      if (f.href) expect(f.href).toMatch(/^#\/next\/(road\/beaverton-rd\/(road|explore|forecast|costs|reports)(\?[\w=&%.+-]+)?|settings\?road=beaverton-rd)$/)
      if (f.href) expect(f.label).toBeTruthy()
    }
  })

  it('says what the Road page says, line for line', () => {
    const text = run('road_overview').text
    for (const l of LINES) expect(text).toContain(`Road page, ${l.label}: ${lineText(road.ctx, l)}`)
    expect(text).toContain('4.35 mi')
    expect(text).toContain('0+00 to 229+58')
  })

  it('says what the Forecast page says', () => {
    const f = road.forecast!, hs = horizons(f), near = hs[0]!.year, far = hs[hs.length - 1]!.year
    expect(run('forecast', { year: '' }).text).toContain(`With no work the road averages PASER ${average(f, near)!.toFixed(1)} in ${near} and ${average(f, far)!.toFixed(1)} in ${far}.`)
  })

  it('names the period behind each total on the Cost Estimates page, as the page does', () => {
    const f = road.forecast!, text = run('costs', { dollars: 'inflated' }).text
    for (const h of horizons(f)) expect(text).toContain(` by ${h.year} (${h.n} years)`)
    expect(text).toContain(`total spent from ${f.start_year}, Inflation adjusted`)
  })

  it('turns down what is not on the road', () => {
    expect(run('at_station', { station: '300+00' })).toMatchObject({ is_error: true, text: expect.stringContaining('0+00 to 229+58') })
    expect(run('at_station', { station: 'near the church' }).is_error).toBe(true)
    expect(run('layer', { layer: 'culverts', from_station: '', to_station: '' }).is_error).toBe(true)
    expect(run('forecast', { year: '1999' }).is_error).toBe(true)
    expect(run('costs', { dollars: 'euros' }).is_error).toBe(true)
    expect(run('nothing').is_error).toBe(true)
  })

  it('finds a guide line by its id', () => {
    for (const g of GUIDE) expect(led.get(g.id)?.text).toBe(g.text)
    expect(led.get('G99')).toBeUndefined()
    expect(TOOLS.length).toBe(10)
  })
})
