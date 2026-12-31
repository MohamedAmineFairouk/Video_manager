package com.local.ar44.repo;

import com.local.ar44.dto.SyncItem;
import org.springframework.data.jpa.repository.JpaRepository;

import java.util.List;

public interface SyncItemRepository extends JpaRepository<SyncItem, Long> {
    List<SyncItem> findAllByOrderByIdAsc();

    boolean existsByVideoId(Long videoId);
}
