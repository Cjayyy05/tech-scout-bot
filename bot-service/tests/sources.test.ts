import { describe, it, expect, vi } from 'vitest';
import { parseSource, publicAddress, readSource, MAX_TEXT } from '../src/sources.js';

describe('canonical URLs and safe network destinations', () => {
  it('folds GitHub file links, aliases and fragments into the same slug', () => {
    for (const key of ['Foo/Bar.git', 'FOO/bar/blob/main/README.md', 'foo/bar/?ref=abc#install']) {
      expect(parseSource('http://www.github.com/' + key)).toEqual({
        slug: 'foo/bar', url: 'https://github.com/foo/bar',
      });
    }
  });
  it('preserves useful article parameters', () => {
    expect(parseSource('https://EXAMPLE.COM/story?id=2&utm_source=hn#notes').url)
      .toBe('https://example.com/story?id=2');
  });
  it.each(['file:///etc/passwd','http://localhost','http://127.1','http://[::ffff:127.0.0.1]',
    'https://169.254.169.254/', 'https://name:password@example.com', 'http://example.com:1234',
    'http://[::1]', 'http://10.0.0.1', 'https://0x7f000001'])('rejects %s', url => {
      expect(() => parseSource(url)).toThrow();
  });
  it('rejects local DNS results and accepts public answers', () => {
    expect(publicAddress('192.168.1.1')).toBe(false);
    expect(publicAddress('fc00::1')).toBe(false);
    expect(publicAddress('8.8.8.8')).toBe(true);
    expect(publicAddress('2606:4700:4700::1111')).toBe(true);
  });
});

describe('mock source downloads', () => {
  it('gets repo metadata and raw README, truncating only the excerpt', async () => {
    const read = vi.fn(async (url: string) => ({
      type: 'text/plain',
      text: url.endsWith('/readme') ? 'x'.repeat(MAX_TEXT + 1) :
        JSON.stringify({ full_name: 'Foo/Bar', stargazers_count: 50, language: 'Rust', private: false }),
    }));
    const result = await readSource('https://github.com/Foo/Bar', 'test', read);
    expect(result).toMatchObject({ title:'Foo/Bar', stars:50, language:'Rust', truncated:true });
    expect(result.text).toHaveLength(MAX_TEXT);
    expect(read).toHaveBeenCalledWith('https://api.github.com/repos/foo/bar/readme', {
      authorization: 'Bearer test', accept:'application/vnd.github.raw+json',
    });
  });
  it('strips boilerplate, decodes entities and keeps tokens away from other hosts', async () => {
    const read = vi.fn(async () => ({ type:'text/html; charset=UTF-8', text:
      '<title>Post</title><nav>Menu</nav><article><p>AI &amp; ML</p><script>bad</script><p>Demo</p></article><footer>ads</footer>' }));
    expect(await readSource('https://example.org', 'test', read)).toMatchObject({title:'Post', text:'AI & ML\nDemo'});
    expect(read).toHaveBeenCalledWith('https://example.org/', {});
  });
  it('refuses non-text media', async () => {
    await expect(readSource('https://example.org', undefined, async () => ({ type:'image/png', text:'bytes' })))
      .rejects.toThrow('Expected HTML');
  });
});
