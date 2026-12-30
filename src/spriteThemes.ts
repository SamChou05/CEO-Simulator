import type { characters } from './spriteArt'

export type Kind = keyof typeof characters

// The three material colors (shadow, light, core) and small pieces of
// pixel art belong to a character. The first piece grows with effort.
// The second is what the character leaves in its wake.
type Theme = [colors: string, seed: string, wake: string, motion: Motion]
type Motion =
  | 'shoot'
  | 'erupt'
  | 'roll'
  | 'glide'
  | 'pulse'
  | 'arc'
  | 'leap'
  | 'swim'
  | 'beat'
  | 'drill'
  | 'skip'
  | 'fold'
export const themes = {
  astra: ['VIW', '..2../.121./12221/.121./..2..', '..1../01210/..1..', 'shoot'],
  sol: ['ROY', '..1../.122./12221/.122./..1..', '...1/..12/.122/0012/.01.', 'erupt'],
  terra: ['JXL', '..11/0121/121./0...', '..22/.211/110.', 'roll'],
  luna: ['FHW', '.122/12../12../.122', '..2/.11/01.', 'glide'],
  reserve: ['BVY', '.11./1221/.11.', '..1/020/1..', 'pulse'],
  hood: ['BAI', '11../.22./..22/.22./11..', '1../.2./1..', 'fold'],
  spark: ['ATI', '..22/.21./122./.2..', '..2/12./.2.', 'arc'],
  orbit: ['EXI', '.11./12.1/1..1/.11.', '12./.12/..1', 'swim'],
  crystal: ['BVD', '..1../.121./12021/.121./..1..', '1.1/.2./.1.', 'pulse'],
  sprout: ['JXL', '.22../1121./.01..', '..2/.21/01.', 'skip'],
  shell: ['BAI', '.111./12..1/1.211/1...1/.111.', '.11/12./.1.', 'roll'],
  keys: ['EHI', '1111/1221/0000', '221/1.1/011', 'drill'],
  owl: ['GOY', '..2../.111./21.12/.111./..2..', '22./.1./.00', 'beat'],
  crown: ['ROP', '11.11/12221/.111./..0..', '1.1/212/.1.', 'skip'],
  sun: ['GPW', '..1../.121./11211/.121./..1..', '1.2/111/.0.', 'roll'],
  leaf: ['JXD', '...2/..21/.210/11..', '12../.12./..21', 'glide'],
  twins: ['FVW', '1.2/212/1.2', '2.1/.1./1.2', 'fold'],
  flash: ['ATY', '..22/.21./1112/..1.', '..2/121/1..', 'shoot'],
  star: ['EXW', '.2./212/.2.', '2../.11/..2', 'arc'],
  bandit: ['EHW', '2..2/0110/.22.', '..2/.2./0..', 'skip'],
  whale: ['FTW', '..11./.12.2/12.../11111', '.11/12./..2', 'swim'],
  dolphin: ['BIW', '..2../.121./11.11', '..2/.12/110', 'leap'],
  llama: ['VPD', '..22./.2122/12121/.111.', '..2/121/11.', 'leap'],
  mesa: ['ROY', '11.11/12221/00.00', '..1/111/0..', 'drill'],
  forge: ['GOR', '22222/.111./..0..', '2.1/11./.0.', 'erupt'],
  fox: ['BVP', '..1../.112./12221/.100.', '..1/221/01.', 'arc'],
  moon: ['VHY', '1..1/1221/1111', '1.2/12./.1.', 'glide'],
  tower: ['JXY', '..2../.111./21112/..0..', '..1/111/..2', 'pulse'],
  radio: ['RPW', '.22./.11./.11./1...', '2.2/111/.0.', 'beat'],
  rabbit: ['RPD', '1.1/2.2/111/.2.', '11./.21/.1.', 'leap'],
  frog: ['JXL', '.121./12121/.111.', '11./.12/1..', 'leap'],
  nova: ['ROY', '21.12/.121./..1..', '1.../1221/.10.', 'beat'],
  diver: ['BTI', '.111./12..1/1...1/.111.', '.12/1.1/.1.', 'pulse'],
  mantis: ['EXL', '2..2/2112/.11.', '2.1/.1./.01', 'fold'],
  pup: ['FHW', '2.2.2/.111./12121', '2.2/.1./121', 'skip'],
  bot: ['EAH', '.1./121/.0.', '11/21', 'drill'],
} satisfies Record<Kind, Theme>

// A motion cycle uses eight poses. Offsets are in whole pixels, so
// even the smallest canvases render without interpolated edges.
type Track = [vertical: number[], horizontal: number[], tilt: number]
export const tracks: Record<Motion, Track> = {
  shoot: [[0, -1, -2, -2, -1, 0, 1, 0], [0, 1, 2, 2, 1, 1, 0, 0], 4],
  erupt: [[0, 1, 1, -1, -2, -1, 0, 0], [0, 0, 0, 0, 0, 0, 0, 0], 0],
  roll: [[0, 0, -1, -1, 0, 1, 1, 0], [0, 1, 2, 1, 0, -1, -2, -1], 1],
  glide: [[0, -1, -1, -1, 0, 1, 1, 1], [0, 0, 1, 1, 1, 0, -1, -1], -2],
  pulse: [[0, 0, -1, 0, 1, 0, 0, 0], [0, -1, 0, 1, 0, 1, 0, 0], 0],
  arc: [[0, -1, -2, -1, 0, 1, 2, 1], [0, 1, 0, -1, 0, 1, 0, -1], 2],
  leap: [[0, 1, -1, -3, -2, 0, 1, 0], [0, -1, 0, 2, 2, 1, 0, 0], 2],
  swim: [[0, 1, 2, 1, 0, -1, -2, -1], [0, 0, 1, 2, 1, 1, 0, -1], -2],
  beat: [[0, -1, -2, -1, 0, -1, -1, 0], [0, 1, 1, 0, -1, 0, 0, 0], 3],
  drill: [[0, 0, 1, 0, 0, 0, -1, 0], [0, -1, 1, -1, 2, 1, 0, 0], 1],
  skip: [[0, -2, -1, 0, 0, -1, 0, 1], [0, -1, 0, 1, 0, 1, 1, 0], 2],
  fold: [[0, 0, -1, 0, 0, 1, 0, 0], [0, -2, -1, 2, 1, -1, 0, 0], 3],
}
