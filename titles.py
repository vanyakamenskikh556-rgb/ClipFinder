"""Suggest compact, self-contained titles from the selected speech."""

import re


THEMES = {
    "Игровой фейл": "Когда план пошёл не так",
    "Яркая реакция": "Реакция стримера",
    "Неожиданный поворот": "Неожиданный поворот",
    "Шутка или панчлайн": "Шутка со стрима",
}
INCOMPLETE_START = re.compile(
    r"^(?:а|и|но|да|ну|вот|это|он|она|они|его|её|их|там|тут|поэтому|because|and|but|so|it|they|he|she)\b",
    re.IGNORECASE,
)
FILLER = re.compile(r"^(?:(?:ну|вот|короче|слушай|okay|well)[,\s]+)+", re.IGNORECASE)
CUE = re.compile(
    r"\d|сколько|вместо|впервые|оказа|выиг|проиг|решил|заработ|миллион|ошиб|почему|никогда"
    r"|instead|earned|won\b|lost\b|never|why|first",
    re.IGNORECASE,
)


def suggest_title(quote, reason):
    sentences = re.findall(r"[^.!?…]+[.!?]+", quote or "")
    titles = []
    for index, sentence in enumerate(sentences):
        title = FILLER.sub("", " ".join(sentence.split()).strip(" —–-\"«»")).rstrip(".")
        word_count = len(title.split())
        if not (3 <= word_count <= 10 and 14 <= len(title) <= 68) or INCOMPLETE_START.match(title):
            continue
        score = 4 * bool(CUE.search(title)) + bool(title.endswith(("?", "!"))) - abs(word_count - 6) / 5
        titles.append((score, index, title[:1].upper() + title[1:]))
    if titles:
        return max(titles)[2]
    return THEMES.get(reason, reason or "Момент со стрима")
