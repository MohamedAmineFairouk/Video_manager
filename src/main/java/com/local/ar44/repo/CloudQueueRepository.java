package com.local.ar44.repo;

import com.local.ar44.dto.CloudQueueItem;
import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.stereotype.Repository;

import java.util.List;
import java.util.Optional;

@Repository
public interface CloudQueueRepository extends JpaRepository<CloudQueueItem, Long> {
    List<CloudQueueItem> findAllByOrderByIdAsc();

    Optional<CloudQueueItem> findFirstByErrorIsNullOrderByIdAsc();

    Optional<CloudQueueItem> findByVideoId(Long videoId);
}
