import type { SpeakerId, StoryCase, StoryLine } from '../story.types';

/**
 * Vụ 1, "Công thức biến mất" (mức BASIC). Original story and characters.
 *
 * What happened: Mrs. Hana locked up at eight and left the recipe book in the
 * kitchen drawer. At a quarter past nine Cora, delivering flour, saw the kitchen
 * lights on and a young man run out of the back door with a book. Only Hana
 * (red tag) and Ben (green tag) have a key; Ben's key was on the kitchen
 * floor, and a torn letter asks Ben to bring the book to Mr. Crumb of the
 * rival Golden Crust Bakery. Ben did it; Victor Crumb paid for it.
 */
const line = (
  id: string,
  speaker: SpeakerId,
  text: string,
  textVi: string,
): StoryLine => ({ id, speaker, text, textVi });

const STRONG = ['keys', 'key-found', 'light', 'letter', 'shadow'];
const pairs = (ids: string[]): [string, string][] =>
  ids.flatMap((a, i) => ids.slice(i + 1).map((b): [string, string] => [a, b]));

export const CASE_01: StoryCase = {
  id: 'case-01',
  title: 'The Missing Recipe',
  titleVi: 'Công thức biến mất',
  level: 'BASIC',
  blurbVi:
    'Cuốn sách công thức gia truyền của tiệm BreadTrans biến mất trong đêm. Hỏi cung, nghe, đọc và tìm manh mối để biết ai đã lấy nó.',
  introVi: [
    'Phố Bánh Mì về đêm rất yên. Sáng nay, tiệm BreadTrans của bà Hana mất một thứ quý hơn cả tiền: cuốn sách công thức gia truyền.',
    'Bà Hana nhờ bạn, thám tử tập sự, cùng trợ lý của bạn tìm ra sự thật trước khi tiệm mở cửa.',
    'Ở đây ai cũng chỉ nói tiếng Anh. Nghe kỹ, đọc kỹ, hỏi lịch sự và ghi lại từng manh mối.',
  ],
  suspects: [
    {
      id: 'ben',
      name: 'Ben',
      role: "Mrs. Hana's helper",
      roleVi: 'thợ phụ của bà Hana',
    },
    {
      id: 'cora',
      name: 'Cora',
      role: 'flour delivery driver',
      roleVi: 'tài xế giao bột',
    },
    {
      id: 'victor',
      name: 'Victor Crumb',
      role: 'owner of Golden Crust Bakery',
      roleVi: 'chủ tiệm Golden Crust, đối thủ',
    },
  ],

  steps: [
    {
      id: 'counter',
      kind: 'interrogate',
      place: 'counter',
      title: 'At the counter',
      lines: [
        line(
          'counter-1',
          'hana',
          'Oh, thank you for coming! Last night someone took my old recipe book. It is very important to me.',
          'Ôi, cảm ơn cháu đã đến! Tối qua có người lấy cuốn sách công thức cũ của cô. Nó rất quan trọng với cô.',
        ),
      ],
      questions: [
        {
          id: 'counter-q1',
          prompt: 'Ask Mrs. Hana when she last saw the recipe book.',
          promptVi:
            'Hỏi bà Hana lần cuối bà thấy cuốn sách công thức là khi nào.',
          options: [
            { id: 'a', text: 'When did you last see the recipe book?' },
            { id: 'b', text: 'When you see the recipe book last?' },
            { id: 'c', text: 'What is a recipe book for?' },
          ],
          correctId: 'a',
          reply: line(
            'counter-r1',
            'hana',
            "At eight o'clock last night. I put it in the kitchen drawer, locked the doors and went home.",
            'Lúc tám giờ tối qua. Cô để nó trong ngăn kéo bếp, khóa cửa rồi về nhà.',
          ),
          wrongReplies: {
            c: line(
              'counter-w1',
              'hana',
              'It is for making bread, dear. But please, we must find it.',
              'Để làm bánh mì, con ạ. Nhưng làm ơn, mình phải tìm nó.',
            ),
          },
          clueId: 'last-seen',
        },
        {
          id: 'counter-q2',
          prompt: 'Ask who has a key to the back door.',
          promptVi: 'Hỏi ai có chìa khóa cửa sau.',
          options: [
            { id: 'a', text: 'Who has a key to the back door?' },
            { id: 'b', text: 'Who has key the back door?' },
            { id: 'c', text: 'Did you lose it? That is your fault!' },
          ],
          correctId: 'a',
          reply: line(
            'counter-r2',
            'hana',
            'Only two people. Me, with a red tag, and my helper Ben, with a green tag.',
            'Chỉ có hai người. Cô, chìa gắn thẻ đỏ, và Ben, người phụ việc, chìa gắn thẻ xanh lá.',
          ),
          wrongReplies: {
            c: line(
              'counter-w2',
              'hana',
              'Please do not say that. I am very worried.',
              'Xin đừng nói vậy. Cô đang rất lo.',
            ),
          },
          clueId: 'keys',
        },
      ],
    },
    {
      id: 'voicemail',
      kind: 'listen',
      place: 'phone',
      title: 'The voicemail',
      lines: [
        line(
          'voicemail-1',
          'cora',
          'Hello, Mrs. Hana. This is Cora from Flour Plus. It is a quarter past nine. I am at your back door with twenty bags of flour. The kitchen lights are on, but nobody is answering. I will leave the bags by the door. Please call me tomorrow. Goodbye.',
          'Chào bà Hana. Cháu là Cora ở Flour Plus. Bây giờ là chín giờ mười lăm. Cháu đang ở cửa sau với hai mươi bao bột. Đèn bếp đang sáng nhưng không ai trả lời. Cháu sẽ để các bao bột cạnh cửa. Mai bà gọi lại cho cháu nhé. Tạm biệt.',
        ),
      ],
      questions: [
        {
          id: 'voicemail-q1',
          prompt: 'What time did Cora call?',
          promptVi: 'Cora gọi lúc mấy giờ?',
          options: [
            { id: 'a', text: 'At nine fifteen.' },
            { id: 'b', text: 'At nine fifty.' },
            { id: 'c', text: 'At eight fifteen.' },
          ],
          correctId: 'a',
        },
        {
          id: 'voicemail-q2',
          prompt: 'What did Cora see?',
          promptVi: 'Cora đã thấy gì?',
          options: [
            { id: 'a', text: 'The kitchen lights were on.' },
            { id: 'b', text: 'The back door was open.' },
            { id: 'c', text: 'The kitchen was dark.' },
          ],
          correctId: 'a',
          clueId: 'light',
        },
        {
          id: 'voicemail-q3',
          prompt: 'Where did Cora leave the flour?',
          promptVi: 'Cora để bột ở đâu?',
          options: [
            { id: 'a', text: 'By the back door.' },
            { id: 'b', text: 'In the kitchen.' },
            { id: 'c', text: 'At the front door.' },
          ],
          correctId: 'a',
        },
      ],
    },
    {
      id: 'kitchen',
      kind: 'search',
      place: 'kitchen',
      title: 'The kitchen',
      lines: [
        line(
          'kitchen-1',
          'narrator',
          'The drawer is open and empty. Look around the kitchen. Read each clue and tap the right thing.',
          'Ngăn kéo mở toang và trống không. Hãy nhìn quanh bếp. Đọc từng gợi ý và chạm đúng đồ vật.',
        ),
      ],
      items: [
        { id: 'key', label: 'key' },
        { id: 'oven-mitts', label: 'oven mitts' },
        { id: 'rolling-pin', label: 'rolling pin' },
        { id: 'scale', label: 'scale' },
        { id: 'whisk', label: 'whisk' },
        { id: 'apron', label: 'apron' },
        { id: 'tray', label: 'baking tray' },
        { id: 'flour', label: 'bag of flour' },
      ],
      questions: [
        {
          id: 'kitchen-q1',
          prompt: 'Find the small thing you use to open a door.',
          promptVi: 'Tìm vật nhỏ dùng để mở cửa.',
          options: [],
          correctId: 'key',
          reply: line(
            'kitchen-r1',
            'narrator',
            "It has a green tag. This is Ben's key!",
            'Nó gắn thẻ xanh lá. Đây là chìa của Ben!',
          ),
          clueId: 'key-found',
        },
        {
          id: 'kitchen-q2',
          prompt: 'Find what you wear on your hands to hold a hot tray.',
          promptVi: 'Tìm thứ đeo vào tay để cầm khay nóng.',
          options: [],
          correctId: 'oven-mitts',
        },
        {
          id: 'kitchen-q3',
          prompt: 'Find the long, round tool you use to flatten dough.',
          promptVi: 'Tìm dụng cụ dài, tròn dùng để cán bột.',
          options: [],
          correctId: 'rolling-pin',
        },
        {
          id: 'kitchen-q4',
          prompt: 'Find the machine that tells you how heavy the flour is.',
          promptVi: 'Tìm cái cân cho biết bột nặng bao nhiêu.',
          options: [],
          correctId: 'scale',
        },
      ],
    },
    {
      id: 'documents',
      kind: 'read',
      place: 'desk',
      title: 'A letter and a receipt',
      lines: [
        line(
          'documents-1',
          'narrator',
          'You find a torn letter in the bin and a delivery receipt on the desk. Read them carefully.',
          'Bạn tìm thấy một lá thư rách trong thùng rác và một biên lai giao hàng trên bàn. Hãy đọc thật kỹ.',
        ),
      ],
      items: [
        { id: 'l1', label: 'Dear Ben,' },
        { id: 'l2', label: 'Thank you for your help.' },
        {
          id: 'l3',
          label:
            "Bring the old recipe book to the park behind the church on Tuesday at ten o'clock.",
        },
        { id: 'l4', label: 'I will give you the money there.' },
        { id: 'l5', label: 'Do not tell Mrs. Hana.' },
        { id: 'l6', label: 'V. Crumb, Golden Crust Bakery' },
        { id: 'r1', label: 'Flour Plus: Delivery Receipt' },
        { id: 'r2', label: '20 bags of flour for BreadTrans Bakery' },
        { id: 'r3', label: 'Driver: Cora' },
        { id: 'r4', label: 'Time: 9:15 pm' },
        { id: 'r5', label: 'Left at the back door. No signature.' },
      ],
      questions: [
        {
          id: 'documents-q1',
          prompt:
            'In the letter, tap the sentence that tells Ben what to bring.',
          promptVi: 'Trong lá thư, chạm vào câu nói Ben phải mang cái gì.',
          options: [],
          from: ['l1', 'l2', 'l3', 'l4', 'l5', 'l6'],
          correctId: 'l3',
          clueId: 'letter',
        },
        {
          id: 'documents-q2',
          prompt: 'In the letter, tap the line that says who wrote it.',
          promptVi: 'Trong lá thư, chạm vào dòng cho biết ai viết thư.',
          options: [],
          from: ['l1', 'l2', 'l3', 'l4', 'l5', 'l6'],
          correctId: 'l6',
        },
        {
          id: 'documents-q3',
          prompt: 'On the receipt, tap the line with the delivery time.',
          promptVi: 'Trên biên lai, chạm vào dòng ghi giờ giao hàng.',
          options: [],
          from: ['r1', 'r2', 'r3', 'r4', 'r5'],
          correctId: 'r4',
          clueId: 'delivery',
        },
      ],
    },
    {
      id: 'ben',
      kind: 'interrogate',
      place: 'office',
      title: 'Talk to Ben',
      lines: [
        line(
          'ben-1',
          'ben',
          'Good morning. I heard about the recipe book. It is terrible news!',
          'Chào buổi sáng. Tôi nghe chuyện cuốn sách công thức rồi. Tin kinh khủng quá!',
        ),
      ],
      questions: [
        {
          id: 'ben-q1',
          prompt: 'Ask Ben where he was last night.',
          promptVi: 'Hỏi Ben tối qua anh ấy ở đâu.',
          suspectId: 'ben',
          options: [
            { id: 'a', text: 'Where were you last night?', rapport: 1 },
            { id: 'b', text: 'Where you were last night?' },
            { id: 'c', text: 'Tell me where you hid the book!', rapport: -1 },
          ],
          correctId: 'a',
          reply: line(
            'ben-r1',
            'ben',
            "I went home at six o'clock. I stayed with my family all evening.",
            'Tôi về nhà lúc sáu giờ. Tôi ở với gia đình cả buổi tối.',
          ),
          wrongReplies: {
            c: line(
              'ben-w1',
              'ben',
              'Hid it? I did not hide anything!',
              'Giấu à? Tôi có giấu gì đâu!',
            ),
          },
          clueId: 'ben-home',
        },
        {
          id: 'ben-q2',
          prompt: 'Ask Ben if he knows Mr. Crumb.',
          promptVi: 'Hỏi Ben có biết ông Crumb không.',
          suspectId: 'ben',
          options: [
            { id: 'a', text: 'Do you know Mr. Crumb?', rapport: 1 },
            { id: 'b', text: 'Does you know Mr. Crumb?' },
            {
              id: 'c',
              text: 'Mr. Crumb is your boss, right? Tell the truth!',
              rapport: -1,
            },
          ],
          correctId: 'a',
          reply: line(
            'ben-r2',
            'ben',
            'Mr. Crumb from Golden Crust? No, I do not know him.',
            'Ông Crumb ở Golden Crust ấy hả? Không, tôi không biết ông ấy.',
          ),
          wrongReplies: {
            c: line(
              'ben-w2',
              'ben',
              'He is not my boss! Why do you ask me that?',
              'Ông ta đâu phải sếp tôi! Sao lại hỏi tôi vậy?',
            ),
          },
          clueId: 'ben-crumb',
        },
      ],
    },
    {
      id: 'cora',
      kind: 'interrogate',
      place: 'back-door',
      title: 'Talk to Cora',
      lines: [
        line(
          'cora-1',
          'cora',
          'Hi. I came back early this morning. Mrs. Hana told me about the book. I want to help.',
          'Chào bạn. Sáng nay tôi quay lại sớm. Bà Hana kể tôi nghe chuyện cuốn sách. Tôi muốn giúp.',
        ),
      ],
      questions: [
        {
          id: 'cora-q1',
          prompt: 'Ask Cora what she saw last night.',
          promptVi: 'Hỏi Cora tối qua cô ấy thấy gì.',
          suspectId: 'cora',
          options: [
            { id: 'a', text: 'What did you see last night?', rapport: 1 },
            { id: 'b', text: 'What you saw last night?' },
            { id: 'c', text: 'You saw everything, so talk!', rapport: -1 },
          ],
          correctId: 'a',
          reply: line(
            'cora-r1',
            'cora',
            'I saw the kitchen lights. I put the flour down and walked to my van.',
            'Tôi thấy đèn bếp sáng. Tôi đặt bột xuống rồi đi về xe tải.',
          ),
          wrongReplies: {
            c: line(
              'cora-w1',
              'cora',
              'Please speak kindly. I am trying to help.',
              'Làm ơn nói nhẹ nhàng thôi. Tôi đang cố giúp mà.',
            ),
          },
        },
        {
          id: 'cora-q2',
          prompt: 'Ask Cora if anyone came out of the back door.',
          promptVi: 'Hỏi Cora có ai đi ra từ cửa sau không.',
          suspectId: 'cora',
          options: [
            {
              id: 'a',
              text: 'Did anyone come out of the back door?',
              rapport: 1,
            },
            { id: 'b', text: 'Anyone did come out of back door?' },
            { id: 'c', text: "It was you, wasn't it? Say yes!", rapport: -1 },
          ],
          correctId: 'a',
          reply: line(
            'cora-r2',
            'cora',
            'Hmm, I am not sure. It was dark, and I was at my van.',
            'Ừm, tôi không chắc. Trời tối, mà tôi lại ở chỗ xe.',
          ),
          wrongReplies: {
            c: line(
              'cora-w2',
              'cora',
              'Me? No! I only brought the flour.',
              'Tôi á? Không! Tôi chỉ giao bột thôi.',
            ),
          },
        },
      ],
    },
  ],

  clues: [
    {
      id: 'last-seen',
      text: "Mrs. Hana put the recipe book in the kitchen drawer at eight o'clock.",
      textVi: 'Bà Hana để cuốn sách công thức vào ngăn kéo bếp lúc tám giờ.',
    },
    {
      id: 'keys',
      text: 'Only two people have a key to the back door: Mrs. Hana and Ben.',
      textVi: 'Chỉ hai người có chìa cửa sau: bà Hana và Ben.',
      strong: true,
    },
    {
      id: 'light',
      text: 'At 9:15 pm the kitchen lights were on, but the bakery was closed.',
      textVi: 'Lúc 9:15 tối đèn bếp sáng, dù tiệm đã đóng cửa.',
      strong: true,
    },
    {
      id: 'key-found',
      text: "A key with a green tag was on the kitchen floor. Ben's key has a green tag.",
      textVi:
        'Một chiếc chìa gắn thẻ xanh lá nằm trên sàn bếp. Chìa của Ben gắn thẻ xanh lá.',
      strong: true,
    },
    {
      id: 'letter',
      text: 'A torn letter asks Ben to bring the recipe book to Mr. Crumb. "Do not tell Mrs. Hana."',
      textVi:
        'Một lá thư rách nhờ Ben mang cuốn sách công thức đến cho ông Crumb. "Đừng nói với bà Hana."',
      strong: true,
    },
    {
      id: 'delivery',
      text: 'Cora left 20 bags of flour at the back door at 9:15 pm. Nobody signed.',
      textVi: 'Cora để 20 bao bột ở cửa sau lúc 9:15 tối. Không ai ký nhận.',
    },
    {
      id: 'ben-home',
      text: "Ben says he went home at six o'clock.",
      textVi: 'Ben nói anh ấy về nhà lúc sáu giờ.',
    },
    {
      id: 'ben-crumb',
      text: 'Ben says he does not know Mr. Crumb.',
      textVi: 'Ben nói anh ấy không biết ông Crumb.',
    },
    {
      id: 'shadow',
      text: 'Cora saw a young man run out of the back door with a book under his arm.',
      textVi:
        'Cora thấy một chàng trai chạy ra cửa sau với một cuốn sách dưới nách.',
      strong: true,
    },
  ],

  rapportBonus: [
    {
      suspectId: 'cora',
      min: 2,
      clueId: 'shadow',
      line: line(
        'cora-bonus',
        'cora',
        'Wait, you were kind to me, so I remember one more thing. A young man ran out of the back door with a book under his arm!',
        'Khoan, bạn tử tế với tôi nên tôi nhớ thêm một chuyện. Một chàng trai chạy ra cửa sau với một cuốn sách dưới nách!',
      ),
    },
  ],

  culpritId: 'ben',
  proofs: pairs(STRONG),

  closing: {
    id: 'closing',
    prompt:
      'Finish the sentence: Ben said he went home at six, but his ___ with the green tag was on the kitchen floor.',
    promptVi:
      'Hoàn thành câu: Ben nói anh ấy về nhà lúc sáu giờ, nhưng ___ gắn thẻ xanh lá của anh ấy lại nằm trên sàn bếp.',
    options: [
      { id: 'a', text: 'key' },
      { id: 'b', text: 'scale' },
      { id: 'c', text: 'apron' },
    ],
    correctId: 'a',
    reply: line(
      'closing-r1',
      'ben',
      'You are right. I am sorry, Mrs. Hana. I took the book.',
      'Bạn nói đúng. Cháu xin lỗi bà Hana. Cháu đã lấy cuốn sách.',
    ),
  },

  endings: [
    {
      stars: 3,
      text: 'Mrs. Hana gets her recipe book back. Ben says sorry, and Mr. Crumb must leave Bread Street. "You are a great detective," she says.',
      textVi:
        'Bà Hana nhận lại cuốn sách công thức. Ben xin lỗi, còn ông Crumb phải rời phố Bánh Mì. "Cháu là một thám tử tuyệt vời", bà nói.',
    },
    {
      stars: 2,
      text: 'Mrs. Hana gets her book back, but it takes a long time. "Good work," she says. "Next time, listen more carefully."',
      textVi:
        'Bà Hana nhận lại cuốn sách, nhưng mất khá nhiều thời gian. "Làm tốt lắm", bà nói. "Lần sau hãy nghe kỹ hơn nhé."',
    },
    {
      stars: 1,
      text: 'Ben gives the book back, but he tells the truth only at the end. "Thank you," says Mrs. Hana. "You still have a lot to learn."',
      textVi:
        'Ben trả lại cuốn sách nhưng chỉ nói thật vào phút cuối. "Cảm ơn cháu", bà Hana nói. "Cháu còn phải học nhiều."',
    },
  ],
  rapportEpilogue: {
    text: 'Cora brings you a warm loaf. "Thank you for listening to me," she says.',
    textVi:
      'Cora mang cho bạn một ổ bánh nóng. "Cảm ơn bạn đã lắng nghe tôi", cô nói.',
  },

  words: [
    { en: 'recipe book', vi: 'sách công thức' },
    { en: 'drawer', vi: 'ngăn kéo' },
    { en: 'key', vi: 'chìa khóa' },
    { en: 'tag', vi: 'thẻ gắn (nhãn)' },
    { en: 'lock', vi: 'khóa (cửa)' },
    { en: 'helper', vi: 'người phụ việc' },
    { en: 'flour', vi: 'bột mì' },
    { en: 'delivery', vi: 'giao hàng' },
    { en: 'receipt', vi: 'biên lai' },
    { en: 'signature', vi: 'chữ ký' },
    { en: 'oven mitts', vi: 'găng tay lò nướng' },
    { en: 'rolling pin', vi: 'cây cán bột' },
    { en: 'scale', vi: 'cái cân' },
    { en: 'apron', vi: 'tạp dề' },
    { en: 'whisk', vi: 'cây đánh trứng' },
    { en: 'baking tray', vi: 'khay nướng' },
    { en: 'a quarter past nine', vi: 'chín giờ mười lăm' },
    { en: 'torn', vi: 'bị xé rách' },
  ],
};
