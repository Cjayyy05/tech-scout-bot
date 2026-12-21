import { expect, it } from 'vitest';
import { readFileSync } from 'node:fs';

type Workflow = {
  id: string;
  nodes: {name:string; type:string; parameters:Record<string, unknown>}[];
  settings: {errorWorkflow?:string};
  connections: Record<string, {main:{node:string}[][]}>;
};
function load(name: string): Workflow {
  return JSON.parse(readFileSync(new URL('../../workflows/'+name+'.json',import.meta.url),'utf8'));
}
const daily = load('01_daily_tech_scout');
const writer = load('02_script_writer');
const errors = load('03_error_handler');

it.each([daily,writer,errors])('checks canvas links, code and webhook protection for $id', workflow => {
  const names = new Set(workflow.nodes.map(n=>n.name));
  expect(names.size).toEqual(workflow.nodes.length);
  expect(workflow.nodes.some(n=>n.type.endsWith('.stickyNote'))).toBe(true);
  for (const [name,edges] of Object.entries(workflow.connections)) {
    expect(names.has(name)).toBe(true);
    for (const edge of edges.main.flat()) expect(names.has(edge.node)).toBe(true);
  }
  for (const node of workflow.nodes) {
    if (node.type.endsWith('.code')) expect(()=>new Function(String(node.parameters.jsCode))).not.toThrow();
    if (node.type.endsWith('.webhook')) expect(node.parameters.authentication).toBe('headerAuth');
    for (const [,ref] of JSON.stringify(node.parameters).matchAll(/\$\('([^']+)'\)/g))
      expect(names.has(ref!)).toBe(true);
  }
});
it('routes production failures and delegates approvals to the authenticated bot', () => {
  expect(daily.settings.errorWorkflow).toBe(errors.id);
  expect(writer.settings.errorWorkflow).toBe(errors.id);
  expect(daily.nodes.some(n=>n.parameters.operation==='sendAndWait')).toBe(false);
  const pitch = daily.nodes.find(n=>n.name==='Write Script or Skip');
  expect(pitch?.parameters.url).toContain('/api/pitch');
  expect(JSON.stringify(pitch?.parameters.headerParameters)).toContain('INTERNAL_SECRET');
  expect(daily.connections['One pitch']?.main[0]?.[0]?.node).toBe(pitch?.name);
});
it('scores only usable responses and breaks ties by demo potential', () => {
  const js = daily.nodes.find(n=>n.name==='Rank eligible sources')!.parameters.jsCode;
  const rank = new Function('$input',String(js));
  const items = [[9,'low'],[2,'high'],[8,'high'],[9,'high']].map(([score,demo_potential])=>
    ({json:{ok:true,data:{score,demo_potential}}}));
  const [out] = rank({all:()=>[...items,{json:{ok:false}}]});
  expect(out.json.ranked).toEqual([items[3]!.json,items[0]!.json,items[2]!.json]);
});
