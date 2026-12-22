package dev.agentpe

import io.kotest.assertions.throwables.shouldThrow
import io.kotest.core.spec.style.FunSpec
import io.kotest.matchers.shouldBe
import io.kotest.matchers.string.shouldContain
import io.ktor.client.request.get
import io.ktor.client.statement.bodyAsText
import io.ktor.http.HttpStatusCode
import io.ktor.server.testing.testApplication
import java.nio.file.Files
import java.nio.file.Path
import kotlin.io.path.copyTo
import kotlin.io.path.createDirectories
import kotlin.io.path.readText
import kotlin.io.path.writeText

val rulesDir: Path = Path.of(System.getenv("RULES_DIR") ?: "../rules")

class RulebookTest : FunSpec({
    fun copyWith(edit: (String) -> String): Path {
        val dir = Files.createTempDirectory("rules")
        dir.resolve("schema").createDirectories()
        rulesDir.resolve("schema/rulebook.schema.json").copyTo(dir.resolve("schema/rulebook.schema.json"))
        dir.resolve("reserve-pay.yaml").writeText(edit(rulesDir.resolve("reserve-pay.yaml").readText()))
        return dir
    }

    test("loads the repository's rulebook with typed values") {
        val rules = Rulebook.load(rulesDir)
        rules.paise("reserve.block.max_amount") shouldBe 1_000_000
        rules.days("reserve.block.max_validity") shouldBe 90
        rules.flag("circle.software.p2m_only") shouldBe true
        rules.rule("registry.debit.verify_each").experimental shouldBe true
    }

    test("refuses a rule without a quote") {
        val dir = copyWith { it.replaceFirst(Regex("    quote: .*\n"), "") }
        shouldThrow<RulebookException> { Rulebook.load(dir) }.message shouldContain "quote"
    }

    test("refuses a rule defined twice") {
        val dir = copyWith { it.replace("id: reserve.block.max_validity", "id: reserve.block.max_amount") }
        shouldThrow<RulebookException> { Rulebook.load(dir) }.message shouldContain "again"
    }

    test("refuses an empty folder and a wrong unit") {
        shouldThrow<RulebookException> { Rulebook.load(Files.createTempDirectory("empty")) }
        shouldThrow<RulebookException> { Rulebook.load(rulesDir).days("reserve.block.max_amount") }
    }

    test("answers /healthz") {
        testApplication {
            application { switchModule(Rulebook.load(rulesDir)) }
            val response = client.get("/healthz")
            response.status shouldBe HttpStatusCode.OK
            response.bodyAsText() shouldContain "not affiliated"
        }
    }
})
