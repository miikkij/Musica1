import { describe, it, expect } from 'vitest';
import { displayName, fullName, MAX_WORDS } from '../src/model/clipname.js';

// Every WAV in the real generations/ folder (Oct 2026): RC v1.4 Loops/One_Shots with
// timestamp + hash, ACE-Step outputs, and the older flat Foundation-1 names.
const REAL = [
  ['ACE/Extend/20261009_183258_lofi_hip_hop_dusty_drums_warm_rhodes.wav', 'Lofi Hip Hop Dusty Drums'],
  ['ACE/Extend/20261009_185008_synthwave_driving_bass_warm_pads.wav', 'Synthwave Driving Bass Warm Pads'],
  ['ACE/Parts/20261009_183301_fingered_funk_bass.wav', 'Fingered Funk Bass'],
  ['ACE/Parts/20261009_185015_deep_synth_bass.wav', 'Deep Synth Bass'],
  ['ACE/Repaint/20261009_183239_lofi_hip_hop_jazzy_saxophone_solo.wav', 'Lofi Hip Hop Jazzy Saxophone'],
  ['ACE/Repaint/20261009_184955_synthwave_screaming_guitar_solo.wav', 'Synthwave Screaming Guitar Solo'],
  ['ACE/Songs/20261009_183219_lofi_hip_hop_dusty_drums_warm_rhodes_vin.wav', 'Lofi Hip Hop Dusty Drums'],
  ['ACE/Songs/20261009_184946_synthwave_driving_bass_warm_pads.wav', 'Synthwave Driving Bass Warm Pads'],
  ['ACE/Stems/20261009_184744_keyboard.wav', 'Keyboard'],
  ['Alto_Sax_Warm_Breathy_Smooth_Rich_Vintage_Complex_Melody_Low_Reverb_8_Bars_120_BPM_F_major_F_minor_8_bars_128BPM_-1.wav', 'Alto Sax Warm Breathy Smooth'],
  ['Alto_Sax_Warm_Breathy_Smooth_Rich_Vintage_Complex_Melody_Low_Reverb_8_Bars_120_BPM_F_major_F_minor_8_bars_128BPM_-1_1.wav', 'Alto Sax Warm Breathy Smooth'],
  ['Bass_Reese_Bass_Medium_Reverb_Ping_Pong_Delay_arp_strummed_medium_speed_dance_chord_progression_rising_top_wide_fat_saw_focused_soft_silky_formant_vocal_gritty_thick_C_minor_4_bars_120BPM_-1.wav', 'Bass Reese Bass Medium Reverb'],
  ['Bell_Pluck_Bright_simple_dance_chord_progression_with_rising_low-pass_F_minor_8_bars_128BPM_-1.wav', 'Bell Pluck Bright Simple Dance'],
  ['Bright_Clean_Pluck_pluck_chord_progression_medium_reverb_with_falling_high-cut_F_minor_8_bars_128BPM_-1.wav', 'Bright Clean Pluck Pluck Chord'],
  ['Bright_Sine_Pluck_medium_speed_strummed_chord_progression_with_melody_medium_reverb_F_minor_8_bars_128BPM_-1.wav', 'Bright Sine Pluck Medium Speed'],
  ['Buzzy_Synth_Square_arp_chord_progression_high_reverb_with_quarter-beat_gate_F_minor_8_bars_128BPM_-1.wav', 'Buzzy Synth Square Arp Chord'],
  ['Clavinet_Keys_rich_fat_soft_siren_heavy_clean_silky_complex_chord_progression_alternating_epic_slow_speed_F_minor_8_bars_128BPM_-1.wav', 'Clavinet Keys Rich Fat Soft'],
  ['Digital_Piano_Chord_Progression_Choir_Complex_Alternating_Ambient_C_major_8_bars_120BPM_-1.wav', 'Digital Piano Chord Progression Choir'],
  ['Digital_Piano_Chord_Progression_Choir_Complex_Alternating_Ambient_C_minor_4_bars_120BPM_-1.wav', 'Digital Piano Chord Progression Choir'],
  ['Female_Vocal_Texture_chord_progression_F_minor_8_bars_128BPM_-1.wav', 'Female Vocal Texture Chord Progression'],
  ['Gritty_Acid_Bassline_303_Synth_Lead_FM_Sub_Upper_Mids_High_Phaser_High_Reverb_Pitch_Bend_8_Bars_140_BPM_E_minor_C_major_4_bars_120BPM_-1.wav', 'Gritty Acid Bassline 303 Synth'],
  ['Loops/20261009_181953_rhodes_piano_warm_a343ff7d.wav', 'Rhodes Piano Warm'],
  ['Loops/20261009_182015_pluck_bright_e4af7c93.wav', 'Pluck Bright'],
  ['Loops/20261009_182019_pluck_bright_fa51fc5f.wav', 'Pluck Bright'],
  ['Loops/20261009_182024_grand_piano_soft_0cfd2d09.wav', 'Grand Piano Soft'],
  ['Loops/20261009_182031_pad_warm_09354129.wav', 'Pad Warm'],
  ['Loops/20261009_185249_kalimba_sparkly_a3f2bb10.wav', 'Kalimba Sparkly'],
  ['Loops/20261009_185258_kalimba_sparkly_39481644.wav', 'Kalimba Sparkly'],
  ['Loops/20261009_204304_ambient_techno_bbf94ba5.wav', 'Ambient Techno'],
  ['One_Shots/20261009_182000_bell_bright_f5c91908.wav', 'Bell Bright'],
  ['One_Shots/20261009_185308_bell_bright_29ab4bac.wav', 'Bell Bright'],
  ['Pan_Flute_Airy_Warm_Soft_Breathy_Spacey_Melody_High_Reverb_Medium_Delay_Slow_Speed_8_Bars_100_BPM_A_minor_F_minor_8_bars_128BPM_-1.wav', 'Pan Flute Airy Warm Soft'],
  ['Piano_warm_rich_vintage_C_minor_4_bars_120BPM_-1.wav', 'Piano Warm Rich Vintage'],
  ['Punchy_Sub_Bass_melody_only_with_rising_low-pass_F_minor_8_bars_128BPM_-1.wav', 'Punchy Sub Bass Melody Rising'],
  ['Reese_Bass_Dark_Deep_Thick_Low_Distortion_Bassline_F_minor_8_bars_128BPM_-1.wav', 'Reese Bass Dark Deep Thick'],
  ['Reese_Bass_Dark_Deep_Thick_Low_Distortion_Bassline_F_minor_8_bars_128BPM_-1_1.wav', 'Reese Bass Dark Deep Thick'],
  ['Rhodes_Piano_Warm_Rich_Vintage_Smooth_Chord_Progression_Complex_Medium_Reverb_8_Bars_120_BPM_D_major_F_minor_8_bars_128BPM_-1.wav', 'Rhodes Piano Warm Rich Vintage'],
  ['Saw_Warm_Synth_dance_chord_progression_with_top_melody_with_quarter-beat_gate_high_reverb_with_falling_high-cut_F_minor_8_bars_128BPM_-1.wav', 'Saw Warm Synth Dance Chord'],
  ['Sub_Bass_Dark_Thick_Gritty_Bassline_Fast_Speed_F_minor_8_bars_128BPM_-1.wav', 'Sub Bass Dark Thick Gritty'],
  ['Sub_Bass_Punchy_Tight_Dark_Bassline_Staccato_F_minor_8_bars_128BPM_-1.wav', 'Sub Bass Punchy Tight Dark'],
  ['Sub_Bass_Punchy_Tight_Dark_Bassline_Staccato_F_minor_8_bars_128BPM_-1_1.wav', 'Sub Bass Punchy Tight Dark'],
  ['Synth_Bass_Dark_Analog_Tight_Rolling_Fast_Speed_F_minor_8_bars_128BPM_-1.wav', 'Synth Bass Dark Analog Tight'],
  ['Synth_Bass_Dark_Analog_Tight_Rolling_Fast_Speed_F_minor_8_bars_128BPM_-1_1.wav', 'Synth Bass Dark Analog Tight'],
  ['Synth_Bass_Dark_Analog_Tight_Rolling_Fast_Speed_F_minor_8_bars_128BPM_-1_2.wav', 'Synth Bass Dark Analog Tight'],
  ['Synth_Bass_Gritty_Analog_Medium_Distortion_Bassline_303_Acid_F_minor_8_bars_128BPM_-1.wav', 'Synth Bass Gritty Analog Medium'],
  ['Synth_Pad_Chord_Progression_Rising_Digital_Bass_Fat_Near_Wide_Silky_Warm_Focused_8_Bars_110_BPM_D_major_C_major_4_bars_120BPM_-1.wav', 'Synth Pad Chord Progression Rising'],
  ['Synth_Synth_Lead_slow_speed_chord_progression_rolling_Medium_Delay_Medium_Reverb_soft_present_metallic_square_crisp_pulse_F_minor_8_bars_128BPM_-1.wav', 'Synth Synth Lead Slow Speed'],
  ['Texture_Atmosphere_Ambient_Airy_Deep_Smooth_Wide_High_Reverb_Plate_Reverb_Sustained_Slow_Speed_8_Bars_110_BPM_A_minor_F_minor_8_bars_128BPM_-1.wav', 'Texture Atmosphere Ambient Airy Deep'],
  ['Warm_Synth_Saw_simple_catchy_melody_only_with_rising_low-pass_F_minor_8_bars_128BPM_-1.wav', 'Warm Synth Saw Simple Catchy'],
  ['chord_progression_F_minor_8_bars_128BPM_-1.wav', 'Chord Progression'],
  ['jungle_drums_C_minor_4_bars_120BPM_-1.wav', 'Jungle Drums'],
  ['strong_bass_F_minor_8_bars_128BPM_-1.wav', 'Strong Bass'],
];

describe('displayName: real generated files', () => {
  it.each(REAL)('%s -> %s', (filename, expected) => {
    expect(displayName(filename)).toBe(expected);
  });

  it('never exceeds the word limit and is never empty', () => {
    for (const [filename] of REAL) {
      const name = displayName(filename);
      expect(name.length).toBeGreaterThan(0);
      expect(name.split(' ').length).toBeLessThanOrEqual(MAX_WORDS);
    }
  });
});

describe('displayName: file name rules', () => {
  it('drops folders, extension, timestamp and hash', () => {
    expect(displayName('Batch_Generation/Loops/run1/20261009_181953_rhodes_piano_warm_a343ff7d.wav')).toBe('Rhodes Piano Warm');
    expect(displayName('Loops\\20261009_182031_pad_warm_09354129.wav')).toBe('Pad Warm');
  });

  it('drops trailing seed and duplicate counters', () => {
    expect(displayName('pad_warm_-1.wav')).toBe('Pad Warm');
    expect(displayName('pad_warm_-1_1.wav')).toBe('Pad Warm');
    expect(displayName('pad_warm_1.wav')).toBe('Pad Warm');
    expect(displayName('pad_warm_-1_12.wav')).toBe('Pad Warm');
  });

  it('drops the MIDI sibling suffix', () => {
    expect(displayName('Loops/20261009_181953_rhodes_piano_warm_a343ff7d_basic_pitch.mid')).toBe('Rhodes Piano Warm');
    expect(displayName('strong_bass_F_minor_8_bars_128BPM_-1_basic_pitch.mid')).toBe('Strong Bass');
  });

  it('drops musical metadata tokens in either spelling', () => {
    expect(displayName('lead_F_minor_8_bars_128BPM_-1.wav')).toBe('Lead');
    expect(displayName('lead_C_major_8_Bars_120_BPM.wav')).toBe('Lead');
    expect(displayName('lead_F#_minor_4bars_125.5bpm.wav')).toBe('Lead');
    expect(displayName('lead_Bb_major.wav')).toBe('Lead');
  });

  it('keeps numbers that are not metadata', () => {
    expect(displayName('acid_303_line.wav')).toBe('Acid 303 Line');
    expect(displayName('808_kick.wav')).toBe('808 Kick');
  });

  it('turns hyphens into spaces and title-cases without lowercasing acronyms', () => {
    expect(displayName('fm_bass_low-pass.wav')).toBe('Fm Bass Low Pass');
    expect(displayName('FM_Synth_high-cut.wav')).toBe('FM Synth High Cut');
  });

  it('drops stop words and collapses separators', () => {
    expect(displayName('melody__only_with___rising.wav')).toBe('Melody Rising');
  });

  it('cleans stretched/transposed renders', () => {
    expect(displayName('Stretched/Loops/gen_take1_125bpm_from128.wav')).toBe('Gen Take1');
    expect(displayName('Stretched/Loops/20261009_182031_pad_warm_09354129_125bpm_from128_+3st_lr_pad.wav')).toBe('Pad Warm');
    // "pad" is only a stretch suffix inside Stretched/
    expect(displayName('Loops/warm_pad.wav')).toBe('Warm Pad');
  });

  it('names stems after the stem', () => {
    expect(displayName('Stems/Loops__beat/4stem/drums.wav')).toBe('Drums');
  });

  it('falls back to the basename when nothing is left', () => {
    expect(displayName('F_minor_8_bars_128BPM_-1.wav')).toBe('F_minor_8_bars_128BPM_-1');
    expect(displayName('-1.wav')).toBe('-1');
    expect(displayName('')).toBe('Clip');
    expect(displayName(null)).toBe('Clip');
  });
});

describe('displayName: prompt from meta', () => {
  it('prefers a cleaned prompt, first five meaningful words', () => {
    expect(displayName('Loops/x_a343ff7d.wav', { prompt: 'Rhodes Piano, Warm, Rich, Vintage, Medium Reverb, Chord Progression' }))
      .toBe('Rhodes Piano Warm Rich Vintage');
    expect(displayName('x.wav', { prompt: 'Sub Bass, Gritty, Dark' })).toBe('Sub Bass Gritty Dark');
    expect(displayName('x.wav', { prompt: 'lofi hip hop with dusty drums, warm rhodes' })).toBe('Lofi Hip Hop Dusty Drums');
  });

  it('drops metadata inside prompts', () => {
    expect(displayName('x.wav', { prompt: 'Pluck, Bright, F minor, 8 bars, 128 BPM' })).toBe('Pluck Bright');
  });

  it('ignores empty, metadata-only or non-string prompts', () => {
    const f = 'Loops/20261009_182031_pad_warm_09354129.wav';
    expect(displayName(f, { prompt: '' })).toBe('Pad Warm');
    expect(displayName(f, { prompt: '  , ,' })).toBe('Pad Warm');
    expect(displayName(f, { prompt: 'F minor' })).toBe('Pad Warm');
    expect(displayName(f, { prompt: 42 })).toBe('Pad Warm');
    expect(displayName(f, null)).toBe('Pad Warm');
    expect(displayName(f)).toBe('Pad Warm');
  });
});

describe('fullName', () => {
  it('is the last path segment with its extension', () => {
    expect(fullName('Loops/20261009_181953_rhodes_piano_warm_a343ff7d.wav')).toBe('20261009_181953_rhodes_piano_warm_a343ff7d.wav');
    expect(fullName('pad.wav')).toBe('pad.wav');
    expect(fullName('A\\B\\c.wav')).toBe('c.wav');
    expect(fullName('')).toBe('');
  });
});
