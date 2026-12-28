package com.local.ar44.service;

import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.stereotype.Component;

import java.io.IOException;
import java.io.OutputStream;
import java.nio.charset.StandardCharsets;

/**
 * Empêche Windows de se mettre en veille (l'écran peut s'éteindre). La demande est portée par un PowerShell qui
 * attend sur son entrée : quand on le ferme, ou si l'application s'arrête, Windows oublie la demande.
 */
@Component
public class KeepAwake {

    private static final Logger log = LoggerFactory.getLogger(KeepAwake.class);
    private static final String REQUEST = "Add-Type -Namespace Ar44 -Name Power -MemberDefinition "
            + "'[DllImport(\"kernel32.dll\")] public static extern uint SetThreadExecutionState(uint flags);'\n"
            + "[void][Ar44.Power]::SetThreadExecutionState([uint32]2147483649)\n"; // ES_CONTINUOUS | ES_SYSTEM_REQUIRED

    private final boolean windows = System.getProperty("os.name").toLowerCase().contains("win");
    private Process process;

    public synchronized void set(boolean awake) {
        if (!windows) return;
        boolean active = process != null && process.isAlive();
        if (awake == active) return;
        if (!awake) {
            process.destroy();
            process = null;
            return;
        }
        try {
            process = new ProcessBuilder("powershell.exe", "-NoLogo", "-NoProfile", "-Command", "-")
                    .redirectOutput(ProcessBuilder.Redirect.DISCARD).redirectError(ProcessBuilder.Redirect.DISCARD).start();
            OutputStream in = process.getOutputStream();
            in.write(REQUEST.getBytes(StandardCharsets.US_ASCII));
            in.flush(); // laissé ouvert : c'est ce qui maintient la demande
        } catch (IOException e) {
            log.warn("[CLOUD] Mise en veille non bloquée : {}", e.getMessage());
        }
    }
}
