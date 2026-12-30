package com.local.ar44.repo;

import com.local.ar44.dto.Video;
import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.data.jpa.repository.Modifying;
import org.springframework.data.jpa.repository.Query;
import org.springframework.data.repository.query.Param;
import org.springframework.stereotype.Repository;
import org.springframework.transaction.annotation.Transactional;

import java.util.List;
import java.util.Optional;

@Repository
public interface VideoRepository extends JpaRepository<Video, Long> {
    boolean existsByCloudFileIdIsNotNull();
    Optional<Video> findFirstByFileNameAndCloudFileIdIsNotNull(String fileName);
    Optional<Video> findFirstByIpadForFile(String fileName);

    /** { compte (null = le premier), nombre, octets } des vidéos du cloud. */
    @Query("select v.cloudAccount, count(v), sum(v.cloudSize) from Video v where v.cloudFileId is not null group by v.cloudAccount")
    List<Object[]> countByCloudAccount();

    /** { createdAt, exported, exportedAt } de chaque vidéo, sans charger les fiches (courbe des statistiques). */
    @Query("select v.createdAt, v.exported, v.exportedAt from Video v")
    List<Object[]> findProgressRows();

    // Requêtes SQL brutes (colonne physique, pas l'attribut converti par JPA) utilisées par
    // TitleObfuscationMigrationRunner pour trouver et réécrire les titres pas encore obfusqués.
    // Un simple save() via l'entité ne suffirait pas : sans changement de valeur Java, Hibernate
    // ne détecterait aucune modification "dirty" et n'émettrait pas l'UPDATE.
    @Query(value = "SELECT id, title FROM video WHERE title IS NOT NULL AND title NOT LIKE 'OBF1:%'", nativeQuery = true)
    List<Object[]> findPlainTitleRows();

    @Modifying
    @Transactional
    @Query(value = "UPDATE video SET title = :title WHERE id = :id", nativeQuery = true)
    void updateTitleRaw(@Param("id") Long id, @Param("title") String title);

}
