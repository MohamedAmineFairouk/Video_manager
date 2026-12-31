package com.local.ar44.repo;

import com.local.ar44.dto.Removal;
import org.springframework.data.jpa.repository.JpaRepository;

public interface RemovalRepository extends JpaRepository<Removal, Long> {
    long countBySlotIsNull();
}
