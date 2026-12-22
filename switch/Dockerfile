# Build from the repository root: docker build -f switch/Dockerfile .
FROM eclipse-temurin:25-jdk AS build
WORKDIR /app/switch
COPY switch/gradle gradle
COPY switch/gradlew switch/*.kts switch/gradle.properties ./
RUN ./gradlew --no-daemon -q dependencies > /dev/null
COPY switch/src src
RUN ./gradlew --no-daemon -q installDist

FROM eclipse-temurin:25-jre
RUN useradd --system agentpe
WORKDIR /app
COPY --from=build /app/switch/build/install/agentpe-switch .
COPY rules /app/rules
ENV RULES_DIR=/app/rules
USER agentpe
EXPOSE 8080
ENTRYPOINT ["bin/agentpe-switch"]
