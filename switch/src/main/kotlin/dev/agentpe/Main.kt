package dev.agentpe

import io.ktor.server.engine.embeddedServer
import io.ktor.server.netty.Netty
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import org.slf4j.LoggerFactory
import kotlin.system.exitProcess

private val log = LoggerFactory.getLogger("dev.agentpe.Main")

fun main(args: Array<String>) {
    val config = Config.fromEnv()
    val sandbox = Sandbox(config, Rulebook.load(config.rulesDir))
    when (args.toList()) {
        emptyList<String>(), listOf("serve") -> serve(config, sandbox)
        listOf("ledger", "verify") -> {
            val report = sandbox.ledger.verify()
            report.problems.forEach(::println)
            println(if (report.balanced) "Ledger balances: ${report.journals} journals, ${report.entries} entries." else "Ledger does not balance.")
            exitProcess(if (report.balanced) 0 else 1)
        }
        else -> {
            System.err.println("Usage: agentpe-switch [serve | ledger verify]")
            exitProcess(2)
        }
    }
}

private fun serve(config: Config, sandbox: Sandbox) {
    val background = CoroutineScope(Dispatchers.IO)
    background.every(500, "scheduler") { sandbox.scheduler.tick() }
    background.every(200, "webhooks") { sandbox.webhooks.deliverDue() }
    log.info("AgentPe switch on port {}. {}", config.port, NOTICE)
    embeddedServer(Netty, port = config.port, host = config.host) { switchModule(sandbox, config.rateLimit) }.start(wait = true)
}

private fun CoroutineScope.every(ms: Long, name: String, work: () -> Unit) = launch {
    while (isActive) {
        try {
            work()
        } catch (e: Exception) {
            log.error("The $name loop failed and will try again", e)
        }
        delay(ms)
    }
}
