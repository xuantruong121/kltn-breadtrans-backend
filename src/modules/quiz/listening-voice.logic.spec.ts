import {
  assignDialogueGenders,
  assignDialogueVoiceKeys,
  requestedGender,
  speakerGender,
} from './listening-voice.logic';

const genders = (...ids: string[]) =>
  Object.fromEntries(assignDialogueGenders(ids.map((id) => ({ id }))));

const voices = (...ids: string[]) =>
  Object.fromEntries(assignDialogueVoiceKeys(ids.map((id) => ({ id }))));

describe('dialogue voices (owner 2026-11-25: "Mark" and "Sarah" both got the male voice)', () => {
  it('gives Mark and Sarah different voices in either order', () => {
    expect(genders('Mark', 'Sarah')).toEqual({ Mark: 'male', Sarah: 'female' });
    expect(genders('Sarah', 'Mark')).toEqual({ Sarah: 'female', Mark: 'male' });
  });

  it('gives an unknown name the voice the other speaker does not have', () => {
    expect(genders('Mark', 'Quinn')).toEqual({ Mark: 'male', Quinn: 'female' });
    expect(genders('Quinn', 'Mark')).toEqual({ Quinn: 'female', Mark: 'male' });
    expect(genders('Quinn', 'Nora')).toEqual({ Quinn: 'male', Nora: 'female' });
  });

  it('keeps the old positional rule for two unknown speakers and a lone speaker', () => {
    expect(genders('Receptionist', 'Tourist')).toEqual({
      Receptionist: 'female',
      Tourist: 'male',
    });
    expect(genders('speaker-1')).toEqual({ 'speaker-1': 'female' });
  });

  it('keeps two men male and gives them different voices', () => {
    expect(genders('Mark', 'David')).toEqual({ Mark: 'male', David: 'male' });
    expect(voices('Mark', 'David')).toEqual({
      Mark: 'male-01',
      David: 'male-02',
    });
  });

  it('gives the three men of the stand-up three different voices (lesson 47)', () => {
    expect(voices('Manager', 'Alex', 'Sam')).toEqual({
      Manager: 'male-01',
      Alex: 'male-02',
      Sam: 'male-03',
    });
  });

  it('gives two speakers of one gender and one of the other their own voices', () => {
    expect(voices('Sarah', 'Emma', 'Mark')).toEqual({
      Sarah: 'female-01',
      Emma: 'female-02',
      Mark: 'male-01',
    });
  });

  it('keeps the number an explicit voiceKey asks for and fills around it', () => {
    expect(
      Object.fromEntries(
        assignDialogueVoiceKeys([
          { id: 'Mark' },
          { id: 'David', voiceKey: 'en-us-male-01' },
        ]),
      ),
    ).toEqual({ Mark: 'male-02', David: 'male-01' });
  });

  it('reads Julian, Clara and honorifics (lessons 57 and 58)', () => {
    expect(genders('Julian', 'Clara')).toEqual({
      Julian: 'male',
      Clara: 'female',
    });
    expect(genders('Dr. Vance', 'Ms. Holloway')).toEqual({
      'Dr. Vance': 'male',
      'Ms. Holloway': 'female',
    });
    expect(speakerGender('Mr. Lee')).toBe('male');
    expect(speakerGender('Mrs. Lee')).toBe('female');
  });

  it('an explicit voiceKey wins, even when both ask for the same voice', () => {
    expect(
      Object.fromEntries(
        assignDialogueGenders([
          { id: 'Mark', voiceKey: 'en-us-female-01' },
          { id: 'Sarah' },
        ]),
      ),
    ).toEqual({ Mark: 'female', Sarah: 'female' });
    expect(
      Object.fromEntries(
        assignDialogueVoiceKeys([
          { id: 'Mark', voiceKey: 'en-us-female-01' },
          { id: 'Sarah' },
        ]),
      ),
    ).toEqual({ Mark: 'female-01', Sarah: 'female-02' });
    expect(
      Object.fromEntries(
        assignDialogueGenders([
          { id: 'A', voiceKey: 'female-01' },
          { id: 'B', voiceKey: 'female-01' },
        ]),
      ),
    ).toEqual({ A: 'female', B: 'female' });
  });

  it('reads common first names as whole words, and roles as before', () => {
    expect(speakerGender('Sarah')).toBe('female');
    expect(speakerGender('Dr. Emily Stone')).toBe('female');
    expect(speakerGender('John')).toBe('male');
    expect(speakerGender('Khách hàng')).toBe('female');
    expect(speakerGender('Nhân viên')).toBe('male');
    expect(speakerGender('Tourist')).toBeNull();
    expect(requestedGender('en-gb-male-01')).toBe('male');
    expect(requestedGender(undefined)).toBeNull();
  });
});
