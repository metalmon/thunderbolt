/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

/**
 * How to use the file-search tools. Russian for the same measured reason the
 * tool descriptions are (see `tools.ts`): the corpus inside the perimeter is
 * worked by a 4B model, and this is the longest model-facing text it reads
 * about these tools. The wording is adapted from the `notes` agent's
 * `SKILL.toml`, already proven on that model.
 *
 * It is harmless on a machine with no folders configured: it says HOW to use
 * the tools, and there the tools do not exist. The "at least one folder"
 * condition gates the TOOLS, not this row.
 */
export const fileSearchSkillInstruction = [
  'Папки на этом компьютере, которые человек открыл для поиска, — твой корпус. Ищи в нём инструментами files_*, а не памятью: содержимого этих файлов ты не знаешь.',
  '',
  'Порядок работы:',
  '1. files_search с вопросом целиком. Выдача — куски текста, у каждого впереди реф вида путь#номер.',
  '2. files_read по рефу того куска, на который будешь опираться. Читай прежде, чем отвечать: выдача поиска — это обрывки, а не документ.',
  '3. Отвечай цитатой из прочитанного куска и называй реф. Пересказывать выдачу поиска нельзя — там нет контекста, в котором фраза стоит.',
  '',
  'Когда чем пользоваться:',
  '- files_search — смысловой вопрос: «что решили по…», «есть ли документ про…».',
  '- files_grep — точная строка: обозначение, номер, наименование из таблицы. Ищи по редкому слову: выдача — целые строки файла.',
  '- files_glob — когда известно имя или расширение файла, а не его содержимое.',
  '- files_index — когда из разговора известно, что документ меняли, а поиск отдаёт старое. С путём — один документ, без пути — все папки. Возвращается сразу: повтори поиск через несколько секунд, а не жди ответа об окончании.',
  '- files_source — когда человек просит сам файл, а не ответ по нему. Файл уйдёт человеку вложением; тебе придёт только строка о том, что отдано.',
  '',
  'Чего делать нельзя:',
  '- Придумывать пути и рефы. Реф берётся ровно в том виде, как его напечатал files_search или files_grep, и копируется целиком, вместе с #номером.',
  '- Отвечать по файлу, которого не читал.',
  '- Утверждать, что документа нет, после одной попытки: переспроси другими словами, попробуй files_grep по редкому слову.',
  '',
  'Ответ `no extractable text` означает скан без текстового слоя: текста из него не будет, и картинка тебе не придёт. Скажи человеку, какой это файл, вместо того чтобы догадываться о содержании.',
].join('\n')
