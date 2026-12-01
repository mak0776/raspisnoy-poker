package com.example.raspisnoypoker.ui

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import kotlin.random.Random

private val felt = Color(0xFF0B3D2E)
private val gold = Color(0xFFD8B45A)
private val modes = listOf("9-ки", "Бескозырка", "Тёмная", "Процент", "Обязон", "1000", "Золото", "Серебро", "Процент на 6 карт")

private data class PlayingCard(val suit: String, val rank: Int, val joker: Int = 0) {
    val label: String get() = when {
        joker == 2 -> "🃏 ЧЁРНЫЙ"
        joker == 1 -> "🃏 КРАСНЫЙ"
        rank == 11 -> "В"
        rank == 12 -> "Д"
        rank == 13 -> "К"
        rank == 14 -> "Т"
        else -> rank.toString()
    }
    val color: Color get() = if (suit == "♥" || suit == "♦" || joker == 1) Color(0xFFB3261E) else Color(0xFF202124)
    val key: Int get() = if (joker > 0) 100 + joker else rank
}

private data class Seat(val name: String, val hand: List<PlayingCard> = emptyList(), val score: Int = 0)

@Composable
fun AppNavHost() {
    var names by remember { mutableStateOf(listOf("Игрок 1", "Игрок 2", "Игрок 3", "Игрок 4")) }
    var mode by remember { mutableStateOf(modes[0]) }
    var redJokerHigh by remember { mutableStateOf(true) }
    var seats by remember { mutableStateOf(names.map { Seat(it) }) }
    var hands by remember { mutableStateOf(List(4) { emptyList<PlayingCard>() }) }
    var current by remember { mutableIntStateOf(0) }
    var played by remember { mutableStateOf(emptyList<Pair<Int, PlayingCard>>()) }
    var tricks by remember { mutableIntStateOf(0) }
    var status by remember { mutableStateOf("Заполните имена и начните раздачу") }
    var started by remember { mutableStateOf(false) }
    var roundScores by remember { mutableStateOf(listOf("", "", "", "")) }
    var showScore by remember { mutableStateOf(false) }

    fun cardsForMode(): Int = when (mode) {
        "9-ки" -> 9
        "Процент на 6 карт" -> 6
        else -> 9
    }
    fun newDeck(): List<PlayingCard> {
        val suits = listOf("♠", "♥", "♦", "♣")
        return (suits.flatMap { s -> (6..14).filterNot { (s == "♠" || s == "♣") && it == 6 }.map { r -> PlayingCard(s, r) } } +
            listOf(PlayingCard("", 0, 1), PlayingCard("", 0, 2))).shuffled()
    }
    fun startRound() {
        val count = cardsForMode()
        val deck = newDeck().toMutableList()
        hands = List(4) { p -> (0 until count).map { deck.removeAt(0) }.sortedWith(compareBy<PlayingCard> { it.suit }.thenBy { it.rank }) }
        seats = names.mapIndexed { i, n -> Seat(n, hands[i], seats.getOrNull(i)?.score ?: 0) }
        current = 0
        played = emptyList()
        tricks = 0
        started = true
        showScore = false
        status = "Ходит: ${names[0]}"
    }

    MaterialTheme {
        Surface(modifier = Modifier.fillMaxSize(), color = felt) {
            Column(modifier = Modifier.fillMaxSize().padding(16.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
                Text("РАСПИСНОЙ ПОКЕР", color = gold, fontSize = 25.sp, fontWeight = FontWeight.Black)
                Text("4 игрока • 36 карт: 34 обычные + 2 джокера", color = Color.White.copy(alpha = .8f), fontSize = 13.sp)
                if (!started) {
                    Card(backgroundColor = Color(0xFF14513D), shape = RoundedCornerShape(16.dp), elevation = 4.dp) {
                        Column(Modifier.padding(14.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
                            Text("ИГРОКИ", color = gold, fontWeight = FontWeight.Bold)
                            names.forEachIndexed { i, n ->
                                OutlinedTextField(value = n, onValueChange = { v -> names = names.toMutableList().also { it[i] = v } },
                                    label = { Text("Игрок ${i + 1}") }, singleLine = true, modifier = Modifier.fillMaxWidth(),
                                    colors = TextFieldDefaults.outlinedTextFieldColors(textColor = Color.White, focusedBorderColor = gold, unfocusedBorderColor = Color.LightGray, focusedLabelColor = gold))
                            }
                            Text("РЕЖИМ ИГРЫ", color = gold, fontWeight = FontWeight.Bold)
                            modes.forEach { m ->
                                Row(verticalAlignment = Alignment.CenterVertically, modifier = Modifier.fillMaxWidth().clickable { mode = m }) {
                                    RadioButton(selected = mode == m, onClick = { mode = m }, colors = RadioButtonDefaults.colors(selectedColor = gold))
                                    Text(m, color = Color.White)
                                }
                            }
                            Divider(color = Color.White.copy(alpha = .2f))
                            Text("Старший джокер", color = gold, fontWeight = FontWeight.Bold)
                            Row(verticalAlignment = Alignment.CenterVertically) {
                                RadioButton(selected = redJokerHigh, onClick = { redJokerHigh = true }, colors = RadioButtonDefaults.colors(selectedColor = gold))
                                Text("Красный", color = Color.White)
                                Spacer(Modifier.width(18.dp))
                                RadioButton(selected = !redJokerHigh, onClick = { redJokerHigh = false }, colors = RadioButtonDefaults.colors(selectedColor = gold))
                                Text("Чёрный", color = Color.White)
                            }
                            Button(onClick = { startRound() }, modifier = Modifier.fillMaxWidth(), colors = ButtonDefaults.buttonColors(backgroundColor = gold, contentColor = Color(0xFF14251D))) {
                                Text("СДАТЬ КАРТЫ", fontWeight = FontWeight.Bold)
                            }
                        }
                    }
                } else {
                    Card(backgroundColor = Color(0xFF14513D), shape = RoundedCornerShape(16.dp)) {
                        Column(Modifier.padding(14.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                            Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
                                Text(mode.uppercase(), color = gold, fontWeight = FontWeight.Bold)
                                Text("Взяток: $tricks", color = Color.White)
                            }
                            Text(status, color = Color.White, fontSize = 18.sp, fontWeight = FontWeight.Bold)
                            Text("Сыграно в текущей взятке: ${played.size}/4", color = Color.White.copy(alpha = .75f))
                            played.forEach { (p, c) -> Text("${names[p]} — ${c.label} ${c.suit}", color = Color.White) }
                            Divider(color = Color.White.copy(alpha = .2f))
                            Text("Карты игрока: ${names[current]}", color = gold, fontWeight = FontWeight.Bold)
                            Text("Выберите карту. После хода передайте устройство следующему игроку.", color = Color.White.copy(alpha = .75f), fontSize = 12.sp)
                            LazyColumn(modifier = Modifier.heightIn(max = 260.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
                                itemsIndexed(hands[current]) { idx, card ->
                                    Row(Modifier.fillMaxWidth().background(Color(0xFFF7F3E8), RoundedCornerShape(8.dp)).clickable {
                                        val leadSuit = played.firstOrNull()?.second?.suit
                                        if (leadSuit != null && card.suit != leadSuit && hands[current].any { it.suit == leadSuit }) {
                                            status = "Нужно положить карту масти $leadSuit"
                                        } else {
                                        val updated = hands.toMutableList()
                                        val hand = updated[current].toMutableList()
                                        hand.removeAt(idx)
                                        updated[current] = hand
                                        hands = updated
                                        played = played + (current to card)
                                        if (played.size == 4) {
                                            val leadSuit = played.first().second.suit
                                            val winning = played.maxByOrNull { (_, c) ->
                                                when {
                                                    c.joker > 0 -> 1000 + (if ((c.joker == 1) == redJokerHigh) 2 else 1)
                                                    c.suit == leadSuit -> c.rank
                                                    else -> 0
                                                }
                                            }!!.first
                                            tricks += 1
                                            status = "Взятку забрал: ${names[winning]}"
                                            current = winning
                                        } else {
                                            current = (current + 1) % 4
                                            status = "Ходит: ${names[current]}"
                                        }
                                        }
                                    }.padding(12.dp), horizontalArrangement = Arrangement.SpaceBetween) {
                                        Text("${card.label} ${card.suit}", color = card.color, fontWeight = FontWeight.Bold)
                                        Text("Сыграть", color = Color(0xFF14513D))
                                    }
                                }
                            }
                            if (played.size == 4) {
                                Button(onClick = { played = emptyList(); status = "Ходит: ${names[current]}" }, modifier = Modifier.fillMaxWidth(), colors = ButtonDefaults.buttonColors(backgroundColor = gold)) {
                                    Text("СЛЕДУЮЩАЯ ВЗЯТКА")
                                }
                            }
                            if (hands.all { it.isEmpty() }) {
                                Button(onClick = { showScore = true }, modifier = Modifier.fillMaxWidth(), colors = ButtonDefaults.buttonColors(backgroundColor = gold)) { Text("ЗАВЕРШИТЬ РАУНД И ВВЕСТИ ОЧКИ") }
                            }
                            Button(onClick = { started = false }, modifier = Modifier.fillMaxWidth(), colors = ButtonDefaults.buttonColors(backgroundColor = Color(0xFF2C5949), contentColor = Color.White)) { Text("В МЕНЮ") }
                        }
                    }
                    Card(backgroundColor = Color(0xFF14513D), shape = RoundedCornerShape(16.dp)) {
                        Column(Modifier.padding(12.dp)) {
                            Text("СЧЁТ", color = gold, fontWeight = FontWeight.Bold)
                            seats.forEachIndexed { i, s -> Text("${s.name}: ${s.score} очков • ${hands[i].size} карт", color = Color.White) }
                        }
                    }
                }
                if (showScore) {
                    AlertDialog(onDismissRequest = { showScore = false }, title = { Text("Очки за раунд") },
                        text = { Column { names.forEachIndexed { i, n -> OutlinedTextField(value = roundScores[i], onValueChange = { v -> roundScores = roundScores.toMutableList().also { it[i] = v } }, label = { Text(n) }, singleLine = true) } } },
                        confirmButton = { TextButton(onClick = {
                            seats = seats.mapIndexed { i, s -> s.copy(score = s.score + (roundScores[i].toIntOrNull() ?: 0)) }
                            names = seats.map { it.name }
                            roundScores = listOf("", "", "", "")
                            showScore = false
                            started = false
                        }) { Text("СОХРАНИТЬ") } },
                        dismissButton = { TextButton(onClick = { showScore = false }) { Text("Отмена") } })
                }
                Spacer(Modifier.weight(1f))
                Text("Пока режим игры на одном устройстве. Для онлайн-комнат понадобится подключить серверную базу.", color = Color.White.copy(alpha = .55f), fontSize = 11.sp)
            }
        }
    }
}
