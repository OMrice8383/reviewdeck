import { describe, it, expect } from 'vitest';
import { lintPlainJapanese } from '../../src/shared/plainTextLint.js';

describe('lintPlainJapanese', () => {
  it('returns no warnings for concise plain Japanese', () => {
    const warnings = lintPlainJapanese({
      title: 'ログインボタンの余白調整',
      plain_summary: 'ボタン文字が2行に折り返されないように整えました。スマホで右端が切れていないか見てください。',
      checklist: ['右端が画面からはみ出していないか'],
    });
    expect(warnings).toEqual([]);
  });

  it('warns when file paths, CSS/code tokens, or excessive length appear', () => {
    const warnings = lintPlainJapanese({
      title: 'LoginButton.tsx の flex-shrink-0 と z-index 修正でめちゃくちゃ長い見出しをここに書くテストケース',
      plain_summary: 'src/components/LoginButton.tsx に white-space: nowrap を適用しました。',
    });
    expect(warnings.some((w) => w.includes('file path'))).toBe(true);
    expect(warnings.some((w) => w.includes('technical'))).toBe(true);
    expect(warnings.some((w) => w.includes('title'))).toBe(true);
  });
});
