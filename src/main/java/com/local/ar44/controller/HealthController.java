package com.local.ar44.controller;

import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.RestController;

import javax.sql.DataSource;
import java.sql.Connection;
import java.sql.SQLException;
import java.util.Map;

/** Voyant de la barre latérale : la base de données répond-elle ? */
@RestController
public class HealthController {

    private final DataSource db;

    public HealthController(DataSource db) {
        this.db = db;
    }

    @GetMapping("/api/health")
    public Map<String, Boolean> health() {
        try (Connection c = db.getConnection()) {
            return Map.of("db", c.isValid(2));
        } catch (SQLException e) {
            return Map.of("db", false);
        }
    }
}
