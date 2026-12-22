package dev.agentpe

import io.ktor.server.engine.embeddedServer
import io.ktor.server.netty.Netty

fun main() {
    val config = Config.fromEnv()
    val rules = Rulebook.load(config.rulesDir)
    embeddedServer(Netty, port = config.port) { switchModule(rules) }.start(wait = true)
}
