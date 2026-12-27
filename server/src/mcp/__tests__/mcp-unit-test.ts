import { hashMcpToken } from '../tokens';
import { MCP_TOOLS } from '../tools';
import { containsPrivateData } from '../../ai/privacy';

test('MCP tokens are stored only as a hash', () => {
  const hash = hashMcpToken('pemcp_example');
  expect(hash).toHaveLength(64);
  expect(hash).not.toContain('pemcp_');
  expect(hashMcpToken('pemcp_example')).toBe(hash);
});

test('the published tool list matches the coaching tools and has no private fields', () => {
  expect(MCP_TOOLS.map((tool) => tool.name)).toEqual([
    'read_activity',
    'read_athlete_profile',
    'read_goals',
    'write_goals',
    'read_workouts',
    'write_workouts',
    'read_bands',
    'read_load',
    'read_safety',
  ]);
  expect(containsPrivateData(MCP_TOOLS)).toBeNull();
});
