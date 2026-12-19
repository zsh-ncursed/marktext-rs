import { describe, expect, it } from 'vitest'

import {
  fileSizeLimit,
  parseExclusions,
  projectSearchParams,
  UNLIMITED_FILE_SIZE
} from './project-search'

describe('parseExclusions', () => {
  it('разбивает по запятым и убирает пробелы', () => {
    expect(parseExclusions('node_modules, target ,dist')).toEqual([
      'node_modules',
      'target',
      'dist'
    ])
  })

  it('разбивает по переносам строк', () => {
    expect(parseExclusions('*.log\nvendor/**')).toEqual(['*.log', 'vendor/**'])
  })

  it('отбрасывает пустые части и дубликаты', () => {
    expect(parseExclusions(' , node_modules, node_modules, ')).toEqual(['node_modules'])
  })

  it('пустая строка даёт пустой список', () => {
    expect(parseExclusions('')).toEqual([])
  })

  it('сохраняет шаблоны с слэшами и драгоценные символы как есть', () => {
    expect(parseExclusions('docs/**/*.md?')).toEqual(['docs/**/*.md?'])
  })
})

describe('projectSearchParams', () => {
  const defaults = (): Parameters<typeof projectSearchParams>[0] => ({
    caseSensitive: false,
    wholeWord: false,
    includeHidden: false,
    respectIgnore: true,
    followSymlinks: false,
    maxFileSize: 2 * 1024 * 1024,
    exclusions: ''
  })

  it('передаёт флаги как есть и нормирует исключения', () => {
    const params = projectSearchParams({
      ...defaults(),
      caseSensitive: true,
      wholeWord: true,
      includeHidden: true,
      followSymlinks: true,
      exclusions: 'node_modules, target'
    })
    expect(params).toEqual({
      caseSensitive: true,
      wholeWord: true,
      includeHidden: true,
      respectIgnore: true,
      followSymlinks: true,
      maxFileSize: 2 * 1024 * 1024,
      exclusions: ['node_modules', 'target']
    })
  })

  it('позитивный лимит сохраняется', () => {
    expect(projectSearchParams({ ...defaults(), maxFileSize: 512 * 1024 }).maxFileSize).toBe(
      512 * 1024
    )
  })

  it('лимит 0 означает «без ограничения» и даёт большое число, а не «не читать ничего»', () => {
    expect(projectSearchParams({ ...defaults(), maxFileSize: 0 }).maxFileSize).toBe(
      UNLIMITED_FILE_SIZE
    )
  })

  it('отрицательное значение трактуется как без лимита', () => {
    expect(projectSearchParams({ ...defaults(), maxFileSize: -1 }).maxFileSize).toBe(
      UNLIMITED_FILE_SIZE
    )
  })
})

describe('fileSizeLimit', () => {
  it('приводит выбранное значение к байтам', () => {
    expect(fileSizeLimit(10 * 1024 * 1024)).toBe(10 * 1024 * 1024)
  })

  it('0 и не-число означают «без лимита»', () => {
    expect(fileSizeLimit(0)).toBe(0)
    expect(fileSizeLimit(Number.NaN)).toBe(0)
  })
})
